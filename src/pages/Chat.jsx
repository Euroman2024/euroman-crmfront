import { useState, useEffect, useRef } from 'react';
import { io } from 'socket.io-client';
import api from '../api/axios';
import EmojiPicker from 'emoji-picker-react';
import { useAuthStore } from '../store/useAuthStore';

// Socket creado como singleton a nivel de módulo para que React StrictMode
// (que monta y desmonta el componente dos veces en desarrollo) no destruya
// la conexión cuando ejecuta el cleanup del primer montaje.
const _socketUrl = (import.meta.env.VITE_SOCKET_URL ||
  (import.meta.env.VITE_API_URL || 'http://localhost:3000/api').replace(/\/api$/, ''));
const socket = io(_socketUrl, {
  autoConnect: true,
  auth: (cb) => cb({ token: useAuthStore.getState().token })
});

// Cuando el backend rechaza la conexión (sin token al cargar la página antes
// del login, o token vencido), socket.io NO reintenta solo y el chat se queda
// sin tiempo real hasta recargar. Reintentamos cuando haya token.
socket.on('connect_error', (err) => {
  console.error('Socket connection error:', err?.message);
  if (!socket.active && useAuthStore.getState().token) {
    setTimeout(() => { if (!socket.connected) socket.connect(); }, 3000);
  }
});
useAuthStore.subscribe((state, prev) => {
  if (state.token && state.token !== prev?.token) {
    if (socket.connected) socket.disconnect();
    socket.connect();
  }
});

const formatPhoneNumber = (value = '') => {
  const digits = String(value || '').replace(/\D/g, '');
  if (!digits) return 'Sin número';

  if (digits.startsWith('593')) {
    const remaining = digits.slice(3);
    const groups = [];
    let rem = remaining;
    while (rem.length > 0) {
      if (rem.length > 4) {
        groups.push(rem.slice(0, 3));
        rem = rem.slice(3);
      } else {
        groups.push(rem);
        rem = '';
      }
    }
    return `+593 ${groups.join(' ')}`.trim();
  }

  // fallback genérico
  return `+${digits}`;
};

const getContactDisplayName = (contacto) => {
  const name = contacto?.nombre?.trim();
  const isUnknown = name ? /^(desconocido|unknown)$/i.test(name) : false;
  if (name && !isUnknown && !name.startsWith('~')) return name;
  return formatPhoneNumber(contacto?.telefono?.split('@')[0] || contacto?.telefono || '');
};

const ZoomableImage = ({ url }) => {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });

  const handleWheel = (e) => {
    e.stopPropagation();
    const zoomChange = e.deltaY * -0.002;
    setZoom(prev => Math.min(Math.max(1, prev + zoomChange), 10)); // max 10x zoom
  };

  const handleMouseDown = (e) => {
    if (zoom > 1) {
      setIsDragging(true);
      setDragStart({ x: e.clientX - pan.x, y: e.clientY - pan.y });
    }
  };

  const handleMouseMove = (e) => {
    if (isDragging) {
      setPan({ x: e.clientX - dragStart.x, y: e.clientY - dragStart.y });
    }
  };

  const handleMouseUp = () => {
    setIsDragging(false);
  };

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [url]);

  return (
    <div 
      className={`flex items-center justify-center w-full h-full ${zoom > 1 ? 'cursor-grab active:cursor-grabbing' : ''}`}
      onWheel={handleWheel}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
    >
      <img
        src={url}
        alt="Vista previa"
        style={{ 
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, 
          transition: isDragging ? 'none' : 'transform 0.1s ease-out',
          transformOrigin: 'center center'
        }}
        className="max-w-[88vw] max-h-[88vh] object-contain rounded-lg shadow-2xl select-none"
        draggable={false}
      />
    </div>
  );
};


export default function Chat() {
  // Constante segura para construir URLs de medios (imágenes, audio, video, documentos).
  // Usar VITE_API_URL directamente crashea si no está definida en producción.
  const API_BASE = (import.meta.env.VITE_API_URL || 'http://localhost:3000/api').replace('/api', '');

  const [accounts, setAccounts] = useState([]);

  const [conversaciones, setConversaciones] = useState([]);
  const [activeChatId, setActiveChatId] = useState(null);
  const activeChatIdRef = useRef(activeChatId);
  const [mensajes, setMensajes] = useState([]);
  const [loadingChats, setLoadingChats] = useState(true);

  // Mantener la referencia actualizada para los sockets
  useEffect(() => {
    activeChatIdRef.current = activeChatId;
    setEditingContactName(false);
    setSelectionMode(false);
    setSelectedMsgIds([]);
  }, [activeChatId]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [replyingTo, setReplyingTo] = useState(null);
  const [editingContactName, setEditingContactName] = useState(false);
  const [newContactName, setNewContactName] = useState('');
  const [updatingName, setUpdatingName] = useState(false);
  const [isInternalNote, setIsInternalNote] = useState(false);
  const user = useAuthStore(state => state.user);
  const fileInputRef = useRef(null);
  const [confirmDialog, setConfirmDialog] = useState(null);
  const [dialogInput, setDialogInput] = useState('');
  const [fullscreenMedia, setFullscreenMedia] = useState(null); // { url, index }
  const [forwardMessage, setForwardMessage] = useState(null);
  const [forwardSearch, setForwardSearch] = useState('');
  const [selectedForwardChats, setSelectedForwardChats] = useState([]);
  const [editingMessage, setEditingMessage] = useState(null); // { id, contenido }
  const [highlightedMsgId, setHighlightedMsgId] = useState(null);
  const [deleteMessageTarget, setDeleteMessageTarget] = useState(null); // mensaje a eliminar (elige para mí / para todos)
  const [deletingMessage, setDeletingMessage] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false); // seleccionar varios mensajes para reenviar juntos
  const [selectedMsgIds, setSelectedMsgIds] = useState([]);
  
  const messagesEndRef = useRef(null);

  // Auto-scroll al final de los mensajes
  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  // Cargar lista de conversaciones
  useEffect(() => {
    const fetchConversaciones = async () => {
      try {
        const { data } = await api.get('/conversaciones');
        setConversaciones(data);
      } catch (error) {
        console.error("Error al cargar chats:", error);
      } finally {
        setLoadingChats(false);
      }
    };
    fetchConversaciones();
  }, []);

  // Cargar mensajes del chat activo
  useEffect(() => {
    if (!activeChatId) return;

    const fetchMensajes = async () => {
      setLoadingMessages(true);
      try {
        const { data } = await api.get(`/conversaciones/${activeChatId}/mensajes`);
        setMensajes(data);
        setTimeout(scrollToBottom, 100);
        // Actualizar el estado local a leido
        setConversaciones(prev => prev.map(c => c.id === activeChatId ? { ...c, estado: 'leido' } : c));
      } catch (error) {
        console.error("Error al cargar mensajes:", error);
      } finally {
        setLoadingMessages(false);
      }
    };
    fetchMensajes();
  }, [activeChatId]);

  // Manejo de tecla ESC para cerrar ventanas o deseleccionar chat
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (showEmojiPicker) {
          setShowEmojiPicker(false);
        } else if (replyingTo) {
          setReplyingTo(null);
        } else {
          setActiveChatId(null);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showEmojiPicker, replyingTo]);

  // Sockets para Tiempo Real
  useEffect(() => {
    // Usar el socket singleton (creado fuera del componente).
    // No lo reconectamos ni desconectamos en cleanup para sobrevivir
    // al doble-montaje de React StrictMode en desarrollo.

    // Escuchar cambios de estado de las líneas (conexión/desconexión)
    const handleStatusChanged = ({ accountId, status }) => {
      setAccounts(prev => prev.map(acc => acc.id === accountId ? { ...acc, estado: status } : acc));
    };

    const handleIncoming = (payload) => {
      const { conversacionId, mensaje } = payload;
      
      // 1. Si es el chat abierto, agregar el mensaje a la vista
      if (activeChatIdRef.current === conversacionId) {
        setMensajes(prev => {
          // Evitar duplicados
          if (prev.some(m => m.id === mensaje.id || m.whatsappMsgId === mensaje.whatsappMsgId)) return prev;
          const newMessages = [...prev, mensaje];
          return newMessages.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
        });
        setTimeout(scrollToBottom, 100);
      }

      // 2. Mover la conversación arriba en la lista y actualizar el "snippet"
      setConversaciones(prev => {
        const idx = prev.findIndex(c => c.id === conversacionId);
        if (idx !== -1) {
          const updated = [...prev];

          // Siempre actualizar preview con el mensaje más reciente
          updated[idx] = {
            ...updated[idx],
            mensajes: [mensaje],
            updatedAt: mensaje.createdAt,
            // Marcar como nuevo SIEMPRE que sea incoming y el chat no esté abierto
            estado: (mensaje.tipo === 'incoming' && activeChatIdRef.current !== conversacionId)
              ? 'nuevo'
              : (mensaje.tipo === 'outgoing' ? 'leido' : updated[idx].estado)
          };

          // Mover al tope de la lista
          const [moved] = updated.splice(idx, 1);
          return [moved, ...updated];
        } else {
          // Chat nuevo: no está en la lista aún.
          const nuevoChat = {
            id: conversacionId,
            contacto: payload.contacto || { nombre: null, telefono: conversacionId },
            whatsappAccount: { id: payload.whatsappAccountId, nombre: 'Línea', estado: 'conectado' },
            estado: mensaje.tipo === 'incoming' ? 'nuevo' : 'leido',
            mensajes: [mensaje],
            updatedAt: mensaje.createdAt
          };

          // Recargar conversaciones completas desde la API para tener datos completos
          api.get('/conversaciones').then(({ data }) => {
            setConversaciones(data);
          }).catch(() => {});

          return [nuevoChat, ...prev];
        }
      });
    };

    const handleChatAssigned = ({ conversacionId, asignadoA, usuario, notaAsignacion }) => {
      setConversaciones(prev => prev.map(c => 
        c.id === conversacionId ? { ...c, asignadoA, usuario, notaAsignacion } : c
      ));
    };

    const handleMessageEdited = ({ mensajeId, contenido }) => {
      setMensajes(prev => prev.map(m => m.id === mensajeId ? { ...m, contenido, editado: true } : m));
    };

    const handleMessageDeleted = ({ mensajeId, conversacionId, eliminadoParaTodos }) => {
      if (eliminadoParaTodos) {
        setMensajes(prev => prev.map(m => m.id === mensajeId ? { ...m, eliminado: true, contenido: '', archivoUrl: null, mimetype: null } : m));
      } else {
        setMensajes(prev => prev.filter(m => m.id !== mensajeId));
      }

      // Si ese mensaje era el que se mostraba como vista previa en la lista de
      // chats, actualizarla también (si no, se queda con el texto viejo en caché).
      let necesitaRecargarLista = false;
      setConversaciones(prev => prev.map(c => {
        if (c.id !== conversacionId || c.mensajes?.[0]?.id !== mensajeId) return c;
        if (eliminadoParaTodos) {
          return { ...c, mensajes: [{ ...c.mensajes[0], eliminado: true, contenido: '', archivoUrl: null, mimetype: null }] };
        }
        // Se eliminó "solo para mí": no sabemos cuál es el mensaje anterior
        // sin consultar al servidor.
        necesitaRecargarLista = true;
        return c;
      }));
      if (necesitaRecargarLista) {
        api.get('/conversaciones').then(({ data }) => setConversaciones(data)).catch(() => {});
      }
    };

    const handleConversationMerged = ({ oldId, newId }) => {
      setConversaciones(prev => prev.filter(c => c.id !== oldId));
      setActiveChatId(prev => prev === oldId ? newId : prev);
    };

    // Al (re)conectar el socket, recargar desde la API: los eventos emitidos
    // mientras estaba caído (redeploy, red inestable, pestaña en segundo plano)
    // se pierden y el chat quedaba "trabado" hasta cerrar sesión.
    const handleReconnectSync = () => {
      api.get('/conversaciones').then(({ data }) => setConversaciones(data)).catch(() => {});
      const chatId = activeChatIdRef.current;
      if (chatId) {
        api.get(`/conversaciones/${chatId}/mensajes`).then(({ data }) => {
          if (activeChatIdRef.current === chatId) setMensajes(data);
        }).catch(() => {});
      }
    };
    // Al volver a la pestaña también se resincroniza, por si el socket murió en silencio.
    const handleVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      if (!socket.connected && useAuthStore.getState().token) socket.connect();
      handleReconnectSync();
    };

    socket.on('connect', handleReconnectSync);
    document.addEventListener('visibilitychange', handleVisibility);
    socket.on('status_changed', handleStatusChanged);
    socket.on('new_message', handleIncoming);
    socket.on('message_sent', handleIncoming);
    socket.on('chat_assigned', handleChatAssigned);
    socket.on('message_edited', handleMessageEdited);
    socket.on('message_deleted', handleMessageDeleted);
    socket.on('conversation_merged', handleConversationMerged);

    return () => {
      // Solo quitamos los listeners (NO desconectamos el socket singleton)
      socket.off('connect', handleReconnectSync);
      document.removeEventListener('visibilitychange', handleVisibility);
      socket.off('status_changed', handleStatusChanged);
      socket.off('new_message', handleIncoming);
      socket.off('message_sent', handleIncoming);
      socket.off('chat_assigned', handleChatAssigned);
      socket.off('message_edited', handleMessageEdited);
      socket.off('message_deleted', handleMessageDeleted);
      socket.off('conversation_merged', handleConversationMerged);
    };
  }, []); // Sin dependencias: los handlers se registran una vez

  // Cargar cuentas de Whatsapp para mostrar estado de las líneas (visible para vendedores)
  useEffect(() => {
    const fetchAccounts = async () => {
      try {
        const { data } = await api.get('/whatsapp-accounts');
        setAccounts(data);
      } catch (error) {
        console.error("Error al cargar cuentas:", error);
      }
    };
    fetchAccounts();
  }, []);

  // Enviar mensaje
  const handleSend = async (e) => {
    e.preventDefault();
    if (!inputText.trim() || !activeChatId || sending) return;

    const payload = {
      conversacionId: activeChatId,
      contenido: inputText,
      isInternalNote: isInternalNote
    };
    
    if (replyingTo) {
      payload.quotedMessageId = replyingTo.id;
    }

    setSending(true);

    try {
      await api.post('/messages/send', payload);
      // Limpiamos el texto y la respuesta
      setInputText('');
      setReplyingTo(null);
      setIsInternalNote(false);
    } catch (error) {
      console.error("Error al enviar mensaje:", error);
      alert("Error al enviar el mensaje. Verifica si el número está conectado.");
    } finally {
      setSending(false);
    }
  };
  const handleForwardMessage = async () => {
    if (!forwardMessage || selectedForwardChats.length === 0) return;
    try {
      setSending(true);
      if (forwardMessage.multi) {
        // Reenvío de varios mensajes seleccionados a la vez
        await api.post('/messages/forward', {
          sourceMessageIds: selectedMsgIds,
          targetConversacionIds: selectedForwardChats
        });
        setSelectionMode(false);
        setSelectedMsgIds([]);
      } else {
        await api.post('/messages/forward', {
          sourceMessageId: forwardMessage.id,
          targetConversacionIds: selectedForwardChats
        });
      }
      setForwardMessage(null);
      setSelectedForwardChats([]);
    } catch (error) {
      console.error("Error reenviando mensaje:", error);
      alert("Error al reenviar el mensaje.");
    } finally {
      setSending(false);
    }
  };

  // Alternar la selección de un mensaje cuando estamos en modo "seleccionar varios"
  const toggleMessageSelection = (msgId) => {
    setSelectedMsgIds(prev =>
      prev.includes(msgId) ? prev.filter(id => id !== msgId) : [...prev, msgId]
    );
  };

  const cancelSelectionMode = () => {
    setSelectionMode(false);
    setSelectedMsgIds([]);
  };

  const filteredForwardChats = conversaciones.filter(c =>
    c.contacto?.nombre?.toLowerCase().includes(forwardSearch.toLowerCase()) ||
    c.contacto?.telefono?.includes(forwardSearch)
  );

  // Al hacer click en un "Mensaje Citado", saltar y resaltar el mensaje original
  const scrollToQuotedMessage = (quotedMensajeId) => {
    if (!quotedMensajeId) return;
    const target = mensajes.find(m => m.whatsappMsgId === quotedMensajeId);
    if (!target) return;
    const el = document.getElementById(`msg-${target.id}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightedMsgId(target.id);
    setTimeout(() => {
      setHighlightedMsgId(prev => (prev === target.id ? null : prev));
    }, 1500);
  };

  // Eliminar mensaje: "para mí" solo lo quita del CRM; "para todos" además lo
  // revoca en WhatsApp (solo es posible para mensajes que TÚ enviaste, WhatsApp
  // no permite borrar del teléfono un mensaje que envió el cliente).
  const handleDeleteMessage = async (forEveryone) => {
    if (!deleteMessageTarget || deletingMessage) return;
    setDeletingMessage(true);
    try {
      await api.delete(`/messages/${deleteMessageTarget.id}`, { data: { forEveryone } });

      const mensajesActualizados = forEveryone
        ? mensajes.map(m => m.id === deleteMessageTarget.id ? { ...m, eliminado: true, contenido: '', archivoUrl: null, mimetype: null } : m)
        : mensajes.filter(m => m.id !== deleteMessageTarget.id);
      setMensajes(mensajesActualizados);

      // Si era el mensaje que se mostraba como vista previa en la lista de
      // chats, actualizarla también con el nuevo último mensaje.
      setConversaciones(prev => prev.map(c => {
        if (c.id !== activeChatId || c.mensajes?.[0]?.id !== deleteMessageTarget.id) return c;
        const nuevoUltimo = mensajesActualizados[mensajesActualizados.length - 1];
        return { ...c, mensajes: nuevoUltimo ? [nuevoUltimo] : [] };
      }));

      setDeleteMessageTarget(null);
    } catch (error) {
      alert(error.response?.data?.message || 'Error al eliminar el mensaje');
    } finally {
      setDeletingMessage(false);
    }
  };

  const handleFileUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file || !activeChatId) return;

    setSending(true);
    const formData = new FormData();
    formData.append('file', file);
    formData.append('conversacionId', activeChatId);
    
    // Si queremos enviar texto junto con la imagen
    if (inputText.trim()) {
      formData.append('contenido', inputText);
      setInputText('');
    }
    
    if (replyingTo) {
      formData.append('quotedMessageId', replyingTo.id);
      setReplyingTo(null);
    }

    try {
      await api.post('/messages/send-media', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
    } catch (error) {
      console.error("Error al enviar archivo:", error);
      alert("Error al enviar el archivo.");
    } finally {
      setSending(false);
      // Reset input
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const activeChat = conversaciones.find(c => c.id === activeChatId);

  const filteredConversaciones = conversaciones.filter(c => {
    if (!searchTerm) return true;
    const displayName = getContactDisplayName(c.contacto).toLowerCase();
    const displayPhone = formatPhoneNumber(c.contacto.telefono?.split('@')[0] || c.contacto.telefono || '').toLowerCase();
    const matchName = displayName.includes(searchTerm.toLowerCase());
    const matchPhone = displayPhone.includes(searchTerm.toLowerCase());
    return matchName || matchPhone;
  });

  const handleEmojiClick = (emojiObject) => {
    setInputText(prev => prev + emojiObject.emoji);
  };

  return (
    <div className="flex h-full w-full bg-background overflow-hidden animate-fade-in">
      
      {/* SIDEBAR IZQUIERDO */}
      <div className={`${activeChatId ? 'hidden md:flex' : 'flex'} w-full md:w-[30%] md:min-w-[350px] md:max-w-[420px] border-r border-border bg-background flex-col z-10`}>
        
        {/* Cabecera del Sidebar */}
        <div className="h-16 px-4 bg-surface flex items-center justify-end border-b border-border">
          <div className="flex items-center gap-4 text-gray-400">
             <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 24 24"><path d="M12.072 1.761a10.05 10.05 0 00-9.303 5.65.977.977 0 00.324 1.273l.204.144a.984.984 0 01.353 1.052l-.209.67c-.204.642.167 1.3.82 1.455l.894.21a.992.992 0 01.737.838l.142.748c.112.585.69 1.002 1.282.93l.89-.108a.984.984 0 011.02.592l.33 0.72c.264.577.97.808 1.543.518l.836-.425a.984.984 0 011.233.197l.55.55c.44.44 1.15.43 1.58-.024l.504-.53a.984.984 0 011.22-.244l.8.44c.56.31 1.25.1 1.52-.47l.3-.64a.984.984 0 011-.56l.83.1a1 1 0 001.07-.86l.08-.7a.984.984 0 01.68-.86l.8-.25c.61-.19.98-.82.84-1.44l-.16-.76a.984.984 0 01.27-1l.6-.6c.45-.45.54-1.16.2-1.72l-.46-.77a.984.984 0 01.03-1.16l.46-.72c.38-.59.27-1.37-.24-1.84l-.64-.58a.984.984 0 01-.26-1.13l.25-.8c.2-.62-.17-1.3-.8-1.46l-.8-.2a.984.984 0 01-.7-.87l-.1-.85c-.06-.6-.62-1.03-1.22-.97l-.84.1a.984.984 0 01-1.04-.63l-.3-.72c-.26-.6-.99-.82-1.57-.5l-.78.43a.984.984 0 01-1.24-.22l-.5-.54c-.45-.48-1.2-.48-1.65-.01l-.48.5a.984.984 0 01-1.23.23l-.75-.4c-.58-.3-1.3-.08-1.58.5l-.27.56a.984.984 0 01-1 .54l-.8-.1c-.6-.08-1.13.3-1.2.9z" /></svg>
             <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 24 24"><path d="M19.005 3.175H4.674C3.642 3.175 3 3.789 3 4.821V21.02l3.544-3.514h12.461c1.033 0 1.664-.596 1.664-1.629V4.821c-.001-1.032-.632-1.646-1.664-1.646zm-4.989 9.869H7.041V11.1h6.975v1.944zm3-4H7.041V7.1h9.975v1.944z"/></svg>
             <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 24 24"><path d="M12 7a2 2 0 10-.001-4.001A2 2 0 0012 7zm0 2a2 2 0 10-.001 3.999A2 2 0 0012 9zm0 6a2 2 0 10-.001 3.999A2 2 0 0012 15z"/></svg>
          </div>
        </div>

        {/* Estado de Líneas (para vendedores) */}
        <div className="px-4 py-3 border-b border-border bg-background flex gap-2 overflow-x-auto">
          {accounts.length === 0 ? (
            <div className="text-gray-500 text-sm">Cargando líneas...</div>
          ) : (
            accounts.map(acc => (
              <div key={acc.id} className={`px-3 py-1 rounded-full text-xs font-semibold whitespace-nowrap ${acc.estado === 'conectado' ? 'bg-green-500/10 text-green-400 border border-green-500/10' : 'bg-red-500/10 text-red-400 border border-red-500/10'}`}>
                {acc.nombre} • {acc.estado}
              </div>
            ))
          )}
        </div>

        {/* Barra de Búsqueda */}
        <div className="p-2 border-b border-border flex items-center bg-background">
           <div className="flex-1 bg-surface rounded-lg flex items-center px-4 py-1.5 gap-3">
              <svg className="w-5 h-5 text-gray-400" fill="currentColor" viewBox="0 0 24 24"><path d="M15.009 13.805h-.636l-.22-.219a5.184 5.184 0 001.256-3.386 5.207 5.207 0 10-5.207 5.208 5.183 5.183 0 003.385-1.255l.221.22v.635l4.004 3.999 1.194-1.195-3.997-4.007zm-4.604 0a3.601 3.601 0 110-7.202 3.601 3.601 0 010 7.202z"/></svg>
              <input 
                type="text" 
                placeholder="Busca un chat o número" 
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="bg-transparent flex-1 text-sm text-[#e9edef] focus:outline-none placeholder-gray-400" 
              />
           </div>
        </div>

        {/* Lista de Chats */}
        <div className="flex-1 overflow-y-auto">
          {loadingChats ? (
            <div className="p-4 text-center text-gray-400">Cargando chats...</div>
          ) : filteredConversaciones.length === 0 ? (
            <div className="p-4 text-center text-gray-500">No hay chats activos.</div>
          ) : (
            filteredConversaciones.map((conv) => {
              const isActive = conv.id === activeChatId;
              const lastMessageData = conv.mensajes?.[0];
              const contactoNombre = getContactDisplayName(conv.contacto);
              let lastMessage = lastMessageData?.eliminado
                ? 'Se eliminó este mensaje'
                : (lastMessageData?.contenido || '...');

              if (!lastMessageData?.eliminado && lastMessageData?.tipo === 'outgoing') {
                lastMessage = `Tú: ${lastMessage}`;
              }
              
              return (
                <button
                  key={conv.id}
                  onClick={() => setActiveChatId(conv.id)}
                  className={`w-full text-left flex items-center gap-3 px-3 py-3 transition-colors hover:bg-hover cursor-pointer
                    ${isActive ? 'bg-hover' : ''}
                    ${conv.whatsappAccount?.estado !== 'conectado' ? 'opacity-50' : ''}
                  `}
                >
                  <div className="w-12 h-12 bg-gray-600 rounded-full flex-shrink-0 flex items-center justify-center font-bold text-xl overflow-hidden">
                    {conv.contacto.fotoPerfilUrl ? (
                      <img 
                        src={conv.contacto.fotoPerfilUrl} 
                        alt={contactoNombre} 
                        className="w-full h-full object-cover" 
                        onError={(e) => { 
                          e.target.onerror = null; 
                          e.target.style.display = 'none'; 
                          e.target.parentElement.innerHTML = '<span class="text-white font-bold">' + contactoNombre.charAt(0).toUpperCase() + '</span>';
                        }} 
                      />
                    ) : (
                      contactoNombre.charAt(0).toUpperCase()
                    )}
                  </div>
                  <div className="flex-1 overflow-hidden border-b border-border/50 pb-3 -mb-3 pt-1">
                    <div className="flex justify-between items-baseline mb-0.5">
                      <h4 className={`text-[16px] flex items-center gap-2 truncate ${conv.estado === 'nuevo' ? 'text-white font-semibold' : 'text-[#e9edef]'}`}>
                        <span className="truncate">{contactoNombre}</span>
                        {conv.contacto?.nombre?.startsWith('~') && (
                          <span className="text-xs text-gray-400 font-normal truncate max-w-[80px]" title={conv.contacto.nombre}>
                            {conv.contacto.nombre}
                          </span>
                        )}
                        {conv.asignadoA && (
                          <span className="shrink-0 text-[10px] bg-[#202c33] text-gray-400 px-1.5 py-0.5 rounded flex items-center" title={`Atendido por ${conv.usuario?.nombre || 'Vendedor'}${conv.notaAsignacion ? ` - ${conv.notaAsignacion}` : ''}`}>
                            <svg className="w-3 h-3 text-primary mr-1" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"></path></svg>
                            {conv.usuario?.nombre?.split(' ')[0] || 'Vendedor'}
                          </span>
                        )}
                      </h4>
                      <span className={`text-[12px] whitespace-nowrap ml-2 ${conv.estado === 'nuevo' ? 'text-primary font-semibold' : 'text-gray-400'}`}>
                        {lastMessageData ? new Date(lastMessageData.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}
                      </span>
                    </div>
                    <div className="flex justify-between items-center">
                      <p className={`text-sm truncate flex-1 ${conv.estado === 'nuevo' ? 'text-white font-semibold' : 'text-gray-400'}`}>
                        {lastMessage}
                      </p>
                      {conv.estado === 'nuevo' && (
                        <span className="min-w-[20px] h-[20px] px-1.5 bg-primary rounded-full text-background text-[11px] font-bold flex items-center justify-center ml-2">
                          1
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* ÁREA CENTRAL */}
      <div className={`${!activeChatId ? 'hidden md:flex' : 'flex'} flex-1 flex-col relative bg-[#0b141a] min-w-0`}>
        
        {/* Capa del Fondo Doodle */}
        <div className="absolute inset-0 bg-wa-doodle z-0"></div>

        {activeChat ? (
          <>
            {/* Cabecera del Chat */}
            <div className="h-16 px-1 md:px-4 bg-surface border-l border-border flex justify-between items-center z-10 w-full min-w-0">
              <div className="flex items-center gap-1 md:gap-4 min-w-0 flex-1">
                 <button onClick={() => setActiveChatId(null)} className="md:hidden text-gray-400 hover:text-white flex-shrink-0 p-1" title="Volver">
                   <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 19l-7-7 7-7"/></svg>
                 </button>
                 <div className="w-8 h-8 md:w-10 md:h-10 bg-gray-600 rounded-full flex items-center justify-center overflow-hidden flex-shrink-0">
                    {activeChat.contacto.fotoPerfilUrl ? (
                      <img 
                        src={activeChat.contacto.fotoPerfilUrl} 
                        alt={getContactDisplayName(activeChat.contacto)} 
                        className="w-full h-full object-cover" 
                        onError={(e) => { 
                          e.target.onerror = null; 
                          e.target.style.display = 'none'; 
                          e.target.parentElement.innerHTML = '<span class="text-white font-bold">' + getContactDisplayName(activeChat.contacto).charAt(0).toUpperCase() + '</span>';
                        }}
                      />
                    ) : (
                      <span className="text-white font-bold">{getContactDisplayName(activeChat.contacto).charAt(0).toUpperCase()}</span>
                    )}
                 </div>
                 <div className="flex flex-col min-w-0">
                   <div className="flex items-center gap-2 min-w-0">
                    <h2 className="text-[#e9edef] text-[15px] md:text-[16px] font-medium truncate flex items-center gap-2">
                      {editingContactName ? (
                        <input
                          autoFocus
                          value={newContactName}
                          onChange={(e) => setNewContactName(e.target.value)}
                          onKeyDown={async (e) => {
                            if (e.key === 'Enter') {
                              try {
                                await api.put(`/contactos/${activeChat.contacto.id}`, { nombre: newContactName.trim() });
                                setConversaciones(prev => prev.map(c => 
                                  c.contacto.id === activeChat.contacto.id 
                                    ? { ...c, contacto: { ...c.contacto, nombre: newContactName.trim() } } 
                                    : c
                                ));
                                setEditingContactName(false);
                              } catch (err) {
                                alert('Error al actualizar nombre');
                              }
                            } else if (e.key === 'Escape') {
                              setEditingContactName(false);
                            }
                          }}
                          className="bg-[#202c33] border-b border-primary outline-none px-1 py-0.5 text-[#e9edef] w-full"
                          placeholder="Nombre del contacto..."
                        />
                      ) : (
                        <>
                          <span className="truncate">{getContactDisplayName(activeChat.contacto)}</span>
                          {activeChat.contacto?.nombre?.startsWith('~') && (
                            <span className="text-sm text-gray-400 font-normal truncate" title={activeChat.contacto.nombre}>
                              {activeChat.contacto.nombre}
                            </span>
                          )}
                          <button onClick={() => {
                            setEditingContactName(true);
                            setNewContactName(activeChat.contacto.nombre?.startsWith('~') ? '' : (activeChat.contacto.nombre || ''));
                          }} className="text-gray-400 hover:text-white flex-shrink-0" title="Editar nombre">
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"></path></svg>
                          </button>
                        </>
                      )}
                    </h2>
                    <div className="text-gray-400 text-[12px] md:text-[13px] truncate flex items-center gap-2">
                      {formatPhoneNumber(activeChat.contacto.telefono?.split('@')[0] || activeChat.contacto.telefono || '')} <span className="hidden sm:inline">  •  Línea: {activeChat.whatsappAccount?.nombre || 'Desconocida'}</span>
                    </div>
                  </div>
                </div>
              </div>
              <div className="flex gap-2 md:gap-4 items-center min-w-0 flex-shrink ml-2 max-w-[50%] md:max-w-none">
                 {activeChat.asignadoA ? (
                   <span className="text-[12px] md:text-[13px] px-2 py-1 md:px-3 rounded bg-[#202c33] text-gray-300 flex items-center gap-1.5 md:gap-2 min-w-0">
                     <svg className="w-4 h-4 text-primary flex-shrink-0 hidden sm:block" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"></path></svg>
                     <div className="flex flex-col min-w-0">
                       <span className="truncate font-medium text-[11px] md:text-[13px]">{activeChat.usuario?.nombre || 'Usuario'}</span>
                       {activeChat.notaAsignacion && <span className="text-[10px] md:text-[11px] text-gray-400 font-normal truncate">{activeChat.notaAsignacion}</span>}
                     </div>
                     {activeChat.asignadoA !== user?.id ? (
                       <button 
                         onClick={() => {
                           setDialogInput('');
                           setConfirmDialog({
                             message: "Este chat ya está siendo atendido. ¿Estás seguro de que deseas tomarlo?",
                             withInput: true,
                             inputPlaceholder: "Escribe una nota breve (ej. 'Atendiendo por repuestos')",
                             onConfirm: async (nota) => {
                               await api.put(`/conversaciones/${activeChat.id}`, { asignadoA: user.id, notaAsignacion: nota });
                             }
                           });
                         }}
                         className="ml-2 text-primary hover:text-white"
                         title="Tomar chat (Quitar a otro usuario)"
                       >
                         <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4"></path></svg>
                       </button>
                     ) : (
                       <button 
                         onClick={() => {
                           setConfirmDialog({
                             message: "¿Deseas soltar este chat para que otro vendedor pueda tomarlo?",
                             onConfirm: async () => {
                               await api.put(`/conversaciones/${activeChat.id}`, { asignadoA: null, notaAsignacion: null });
                             }
                           });
                         }}
                         className="ml-2 text-red-400 hover:text-red-300 flex items-center"
                         title="Soltar chat"
                       >
                         <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12"></path></svg>
                       </button>
                     )}
                   </span>
                 ) : (
                   <button 
                     onClick={() => {
                       setDialogInput('');
                       setConfirmDialog({
                         message: "¿Deseas tomar este chat?",
                         withInput: true,
                         inputPlaceholder: "Escribe una nota breve (ej. 'Atendiendo por repuestos')",
                         onConfirm: async (nota) => {
                           await api.put(`/conversaciones/${activeChat.id}`, { asignadoA: user.id, notaAsignacion: nota });
                         }
                       });
                     }}
                     className="text-[13px] px-3 py-1.5 rounded bg-primary text-background font-bold hover:bg-opacity-80 transition-colors flex items-center gap-2"
                   >
                     <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 15l-2 5L9 9l11 4-5 2zm0 0l5 5M7.188 2.239l.777 2.897M5.136 7.965l-2.898-.777M13.95 4.05l-2.122 2.122m-5.657 5.656l-2.12 2.122"></path></svg>
                     Tomar Chat
                   </button>
                 )}
                 <div className="flex gap-4 text-gray-400 ml-4">
                   <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 24 24"><path d="M15.9 14.3H15l-.3-.3c1-1.1 1.6-2.7 1.6-4.3 0-3.7-3-6.7-6.7-6.7S3 6 3 9.7s3 6.7 6.7 6.7c1.6 0 3.2-.6 4.3-1.6l.3.3v.8l5.1 5.1 1.5-1.5-5-5.2zm-6.2 0c-2.6 0-4.6-2.1-4.6-4.6s2.1-4.6 4.6-4.6 4.6 2.1 4.6 4.6-2.1 4.6-4.6 4.6z"/></svg>
                   <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 24 24"><path d="M12 7a2 2 0 10-.001-4.001A2 2 0 0012 7zm0 2a2 2 0 10-.001 3.999A2 2 0 0012 9zm0 6a2 2 0 10-.001 3.999A2 2 0 0012 15z"/></svg>
                </div>
              </div>
            </div>

            {/* Barra de selección múltiple (para reenviar varios mensajes juntos) */}
            {selectionMode && (
              <div className="bg-surface border-b border-border px-4 py-2.5 flex items-center justify-between z-20 flex-shrink-0">
                <div className="flex items-center gap-3">
                  <button onClick={cancelSelectionMode} className="text-gray-400 hover:text-white" title="Cancelar selección">
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12"></path></svg>
                  </button>
                  <span className="text-[#e9edef] text-sm font-medium">
                    {selectedMsgIds.length} seleccionado{selectedMsgIds.length !== 1 ? 's' : ''}
                  </span>
                </div>
                <button
                  onClick={() => setForwardMessage({ multi: true })}
                  disabled={selectedMsgIds.length === 0}
                  className="bg-primary hover:bg-primary/90 text-white w-9 h-9 rounded-full flex items-center justify-center disabled:opacity-40 disabled:cursor-not-allowed transition-all"
                  title="Reenviar seleccionados"
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M14 5l7 7m0 0l-7 7m7-7H3"></path></svg>
                </button>
              </div>
            )}

            {/* Historial de Mensajes */}
            <div className="flex-1 overflow-y-auto p-4 md:px-[5%] lg:px-[10%] space-y-2 z-10 flex flex-col min-w-0 overflow-x-hidden">
              {loadingMessages ? (
                <div className="text-center text-gray-500 mt-10">Cargando mensajes...</div>
              ) : mensajes.length === 0 ? (
                <div className="text-center text-gray-500 mt-10">No hay mensajes.</div>
              ) : (
                mensajes.map((msg) => {
                  const isOutgoing = msg.tipo === 'outgoing';
                  const isInternal = msg.mimetype === 'internal-note';
                  const isSticker = msg.mimetype === 'image/webp';
                  return (
                    <div key={msg.id} id={`msg-${msg.id}`} className={`flex items-center gap-2 ${isOutgoing ? 'justify-end' : 'justify-start'} group w-full mb-1`}>
                      {selectionMode && !msg.eliminado && (
                        <button
                          onClick={() => toggleMessageSelection(msg.id)}
                          className="flex-shrink-0"
                          title="Seleccionar mensaje"
                        >
                          <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center transition-colors ${selectedMsgIds.includes(msg.id) ? 'bg-primary border-primary' : 'border-gray-500 bg-black/20'}`}>
                            {selectedMsgIds.includes(msg.id) && (
                              <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M5 13l4 4L19 7"></path></svg>
                            )}
                          </div>
                        </button>
                      )}
                      <div className={`relative max-w-[85%] md:max-w-[70%] rounded-lg break-words transition-shadow duration-300 ${
                        highlightedMsgId === msg.id ? 'ring-2 ring-primary' : ''
                      } ${
                        isSticker
                          ? 'bg-transparent'
                          : `px-2.5 py-1.5 shadow-sm ${
                              isInternal
                                ? 'bg-yellow-100 text-yellow-900 rounded-tr-none border border-yellow-200'
                                : isOutgoing
                                  ? 'bg-bubble-out text-[#e9edef] rounded-tr-none'
                                  : 'bg-bubble-in text-[#e9edef] rounded-tl-none'
                            }`
                      }`}>
                        {msg.eliminado ? (
                          <p className="text-[13.5px] italic text-gray-400 flex items-center gap-1.5 pr-10">
                            <svg className="w-4 h-4 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636"></path></svg>
                            Se eliminó este mensaje
                          </p>
                        ) : (
                        <>
                        {/* Botones Flotantes (Seleccionar, Responder, Reenviar, Editar, Eliminar) */}
                        {!selectionMode && (
                        <div className={`absolute top-1 ${isOutgoing ? 'left-[-170px]' : 'right-[-130px]'} opacity-0 group-hover:opacity-100 transition-opacity flex gap-1 z-10`}>
                          <button
                            onClick={() => { setSelectionMode(true); setSelectedMsgIds([msg.id]); }}
                            className="bg-surface p-1.5 rounded-full text-gray-400 hover:text-white shadow-md"
                            title="Seleccionar varios mensajes"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"></path></svg>
                          </button>
                          {isOutgoing && (
                            <button
                              onClick={() => setEditingMessage({ id: msg.id, contenido: msg.contenido })}
                              className="bg-surface p-1.5 rounded-full text-gray-400 hover:text-blue-400 shadow-md"
                              title="Editar mensaje"
                            >
                              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>
                            </button>
                          )}
                          <button
                            onClick={() => setDeleteMessageTarget(msg)}
                            className="bg-surface p-1.5 rounded-full text-gray-400 hover:text-red-400 shadow-md"
                            title="Eliminar mensaje"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
                          </button>
                          <button
                            onClick={() => setForwardMessage(msg)}
                            className="bg-surface p-1.5 rounded-full text-gray-400 hover:text-white shadow-md"
                            title="Reenviar mensaje"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M14 5l7 7m0 0l-7 7m7-7H3"></path></svg>
                          </button>
                          <button 
                            onClick={() => setReplyingTo(msg)}
                            className="bg-surface p-1.5 rounded-full text-gray-400 hover:text-white shadow-md"
                            title="Responder a este mensaje"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 10h10a8 8 0 018 8v2M3 10l6 6m-6-6l6-6"/></svg>
                          </button>
                        </div>
                        )}

                        {/* Triangulito simulado */}
                        {!isSticker && (
                          <div className={`absolute top-0 w-2 h-3 ${isOutgoing ? '-right-2 text-bubble-out' : '-left-2 text-bubble-in'} ${isInternal ? '!text-yellow-100' : ''}`}>
                             <svg viewBox="0 0 8 13" width="8" height="13"><path opacity=".13" fill="#0000000" d="M1.533 3.568L8 12.193V1H2.812C1.042 1 .474 2.156 1.533 3.568z"></path><path fill="currentColor" d="M1.533 2.568L8 11.193V0H2.812C1.042 0 .474 1.156 1.533 2.568z"></path></svg>
                          </div>
                        )}
                        
                        {isInternal && (
                          <div className="flex items-center gap-1 mb-1 text-yellow-700 text-[11px] font-bold uppercase tracking-wider border-b border-yellow-200/50 pb-1">
                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"></path></svg>
                            Nota Interna
                          </div>
                        )}
                        
                        {msg.archivoUrl && msg.mimetype?.startsWith('image/') && (
                          <img 
                            src={`${API_BASE}${msg.archivoUrl}`} 
                            alt="Adjunto" 
                            onLoad={scrollToBottom}
                            onClick={() => {
                              if (isSticker) return;
                              const allImgs = mensajes.filter(m => m.archivoUrl && m.mimetype?.startsWith('image/') && m.mimetype !== 'image/webp');
                              const idx = allImgs.findIndex(m => m.id === msg.id);
                              setFullscreenMedia({ url: `${API_BASE}${msg.archivoUrl}`, index: idx, imgs: allImgs });
                            }}
                            className={msg.mimetype === 'image/webp' ? "w-32 h-32 object-contain mb-1 drop-shadow-md bg-transparent" : "max-w-full max-h-[350px] w-auto object-cover md:object-contain rounded-md mb-1 cursor-pointer hover:opacity-90 transition-opacity"} 
                          />
                        )}
                        {msg.archivoUrl && msg.mimetype?.startsWith('audio/') && (
                          <audio src={`${API_BASE}${msg.archivoUrl}`} controls onLoadedData={scrollToBottom} className="max-w-full mb-1 h-10 w-[250px]" />
                        )}
                        {msg.archivoUrl && msg.mimetype?.startsWith('video/') && (
                          <video src={`${API_BASE}${msg.archivoUrl}`} controls onLoadedData={scrollToBottom} className="max-w-full max-h-[350px] w-auto rounded-md mb-1" />
                        )}
                        {msg.archivoUrl && !msg.mimetype?.startsWith('image/') && !msg.mimetype?.startsWith('audio/') && !msg.mimetype?.startsWith('video/') && (
                          <a href={`${API_BASE}${msg.archivoUrl}`} target="_blank" rel="noreferrer" className="flex items-center gap-2 bg-black/20 p-2 rounded-lg mb-1 text-sm hover:bg-black/30 transition-colors text-white break-all">
                            <svg className="w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"></path></svg>
                            Descargar Archivo
                          </a>
                        )}

                        {/* Visualizar mensaje citado si existe (click = ir al mensaje original) */}
                        {msg.quotedContenido && (
                          <div
                            onClick={() => scrollToQuotedMessage(msg.quotedMensajeId)}
                            className={`mb-1 p-1.5 rounded-md text-[13px] border-l-4 opacity-90 ${msg.quotedMensajeId ? 'cursor-pointer hover:opacity-100' : ''}
                            ${isOutgoing ? 'bg-black/10 border-[#103629] text-[#e9edef]' : 'bg-black/5 border-primary text-[#e9edef]'}
                          `}>
                            <p className={`font-semibold text-xs mb-0.5 ${isOutgoing ? 'text-[#103629]' : 'text-primary'}`}>
                              Mensaje Citado
                            </p>
                            <p className="truncate opacity-80">{msg.quotedContenido}</p>
                          </div>
                        )}

                        {/* Texto del mensaje o input de edición */}
                        {editingMessage?.id === msg.id ? (
                          <div className="flex flex-col gap-1 mt-1">
                            <textarea
                              autoFocus
                              value={editingMessage.contenido}
                              onChange={e => setEditingMessage({ ...editingMessage, contenido: e.target.value })}
                              className="bg-black/20 text-[#e9edef] rounded p-1.5 text-sm w-full resize-none focus:outline-none focus:ring-1 focus:ring-primary"
                              rows={2}
                            />
                            <div className="flex gap-2 justify-end">
                              <button onClick={() => setEditingMessage(null)} className="text-xs text-gray-400 hover:text-white px-2 py-1">Cancelar</button>
                              <button
                                onClick={async () => {
                                  try {
                                    await api.put(`/messages/${msg.id}/edit`, { contenido: editingMessage.contenido });
                                    setMensajes(prev => prev.map(m => m.id === msg.id ? { ...m, contenido: editingMessage.contenido, editado: true } : m));
                                    setEditingMessage(null);
                                  } catch (e) { alert('Error al editar'); }
                                }}
                                className="text-xs bg-primary text-white px-2 py-1 rounded hover:bg-primary/90"
                              >Guardar</button>
                            </div>
                          </div>
                        ) : (
                          !isSticker && msg.contenido && !['[image]', '[video]', '[audio]', '[document]', '[sticker]'].includes(msg.contenido) && (
                            <p className={`text-[14.5px] whitespace-pre-wrap break-words leading-relaxed pr-10 ${isInternal ? 'text-yellow-900' : ''}`}>
                              {msg.contenido}
                              {msg.editado && <span className="text-[11px] text-gray-400 ml-1 italic">(editado)</span>}
                            </p>
                          )
                        )}
                        </>
                        )}
                        <span className={`text-[11px] absolute bottom-1.5 right-2 leading-none ${isSticker ? 'text-white drop-shadow-md bg-black/40 px-1.5 py-0.5 rounded-full' : isInternal ? 'text-yellow-700' : 'text-gray-400'}`}>
                          {new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          {isOutgoing && !isInternal && (
                             <svg className="inline-block w-[15px] h-[15px] ml-1 text-gray-400" fill="currentColor" viewBox="0 0 16 15"><path d="M15.01 3.316l-.478-.372a.365.365 0 0 0-.51.063L8.666 9.879a.32.32 0 0 1-.484.033l-.358-.325a.319.319 0 0 0-.484.032l-.378.483a.418.418 0 0 0 .036.541l1.32 1.266c.143.14.361.125.484-.033l6.272-8.048a.366.366 0 0 0-.064-.512zm-4.1 0l-.478-.372a.365.365 0 0 0-.51.063L4.566 9.879a.32.32 0 0 1-.484.033L1.891 7.769a.366.366 0 0 0-.515.006l-.423.433a.364.364 0 0 0 .006.514l3.258 3.185c.143.14.361.125.484-.033l6.272-8.048a.365.365 0 0 0-.063-.51z"/></svg>
                          )}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
              {/* Elemento invisible para forzar el auto-scroll */}
              <div ref={messagesEndRef} />
            </div>

            {/* Recuadro de Citar Mensaje (Preview) */}
            {replyingTo && (
              <div className="absolute bottom-16 left-0 w-full bg-surface/95 backdrop-blur border-t border-border p-3 flex items-center justify-between z-20">
                <div className="flex-1 bg-background border-l-4 border-primary rounded-r p-2 ml-14 mr-4">
                  <p className="text-primary text-xs font-bold mb-1">
                    {replyingTo.tipo === 'outgoing' ? 'Tú' : getContactDisplayName(activeChat.contacto || {})}
                  </p>
                  <p className="text-gray-400 text-xs truncate max-w-full">
                    {replyingTo.contenido || (replyingTo.archivoUrl ? 'Archivo adjunto' : '')}
                  </p>
                </div>
                <button 
                  onClick={() => setReplyingTo(null)}
                  className="p-2 text-gray-400 hover:text-white mr-4"
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12"/></svg>
                </button>
              </div>
            )}

            {/* Input de Envío */}
            <div className="min-h-[64px] px-1 md:px-4 py-1.5 md:py-0 bg-surface flex items-center gap-1 md:gap-4 z-10 w-full relative flex-wrap sm:flex-nowrap">
              {activeChat.whatsappAccount?.estado === 'conectado' ? (
                <>
                  {showEmojiPicker && (
                    <div className="absolute bottom-16 left-4 z-50">
                      <EmojiPicker 
                        theme="dark" 
                        onEmojiClick={handleEmojiClick}
                        autoFocusSearch={false}
                      />
                    </div>
                  )}
                  <div className="flex items-center gap-1 md:gap-2">
                    <button 
                      onClick={() => setIsInternalNote(!isInternalNote)}
                      className={`${isInternalNote ? 'text-yellow-500' : 'text-gray-400'} hover:text-yellow-400 transition-colors p-1.5`}
                      title="Nota Interna (Sólo visible para vendedores)"
                    >
                      <svg className="w-5 h-5 md:w-6 md:h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"></path></svg>
                    </button>
                  <button 
                    onClick={() => setShowEmojiPicker(!showEmojiPicker)}
                    className={`${showEmojiPicker ? 'text-primary' : 'text-gray-400'} hover:text-white transition-colors p-1.5`}
                  >
                     <svg className="w-6 h-6 md:w-7 md:h-7" fill="currentColor" viewBox="0 0 24 24"><path d="M9.153 11.603c.795 0 1.439-.879 1.439-1.962s-.644-1.962-1.439-1.962-1.439.879-1.439 1.962.644 1.962 1.439 1.962zm-3.204 1.362c-.026-.307-.131 5.218 6.063 5.551 6.066-.25 6.066-5.551 6.066-5.551-6.078 1.416-12.129 0-12.129 0zm11.363-1.108s-.669 1.959-5.051 1.959c-3.379 0-5.353-1.959-5.353-1.959s5.897-1.15 10.404 0zM11.804 1.011C5.609 1.011.978 6.033.978 12.228s4.826 10.761 11.021 10.761S23.02 18.423 23.02 12.228c.001-6.195-5.021-11.217-11.216-11.217zM12 21.354c-5.273 0-9.381-3.886-9.381-9.159s3.942-9.548 9.215-9.548 9.548 4.275 9.548 9.548c-.001 5.272-4.109 9.159-9.382 9.159zm3.108-9.751c.795 0 1.439-.879 1.439-1.962s-.644-1.962-1.439-1.962-1.439.879-1.439 1.962.644 1.962 1.439 1.962z"/></svg>
                  </button>
                  <input 
                    type="file" 
                    ref={fileInputRef} 
                    onChange={handleFileUpload} 
                    className="hidden" 
                    disabled={sending}
                  />
                  <button 
                    onClick={() => fileInputRef.current?.click()}
                    disabled={sending}
                    className="text-gray-400 hover:text-white transition-colors p-1.5 disabled:opacity-50"
                  >
                     <svg className="w-6 h-6 md:w-7 md:h-7" fill="currentColor" viewBox="0 0 24 24"><path d="M1.816 15.556v.002c0 1.502.584 2.912 1.646 3.972s2.472 1.647 3.974 1.647a5.58 5.58 0 003.972-1.645l9.547-9.548c.769-.768 1.147-1.767 1.058-2.817-.079-.968-.548-1.927-1.319-2.698-1.594-1.592-4.068-1.711-5.517-.262l-7.916 7.915c-.881.881-.792 2.25.214 3.261.959.958 2.423 1.053 3.263.215l5.511-5.512c.28-.28.267-.722.053-.936l-.244-.244c-.191-.191-.567-.349-.957.04l-5.506 5.506c-.18.18-.635.127-.976-.214-.098-.097-.576-.613-.213-.973l7.915-7.917c.818-.817 2.267-.699 3.23.262.5.501.802 1.1.849 1.685.051.573-.156 1.111-.589 1.543l-9.547 9.549a3.97 3.97 0 01-2.829 1.171 3.975 3.975 0 01-2.83-1.173 3.973 3.973 0 01-1.172-2.828c0-1.071.415-2.076 1.172-2.83l7.209-7.211c.157-.157.264-.579.028-.814L11.5 4.36a.572.572 0 00-.834.018l-7.205 7.207a5.577 5.577 0 00-1.645 3.971z"/></svg>
                  </button>
                  </div>
                  <form className="flex-1 min-w-[200px] w-full relative" onSubmit={handleSend}>
                    <textarea 
                      value={inputText}
                      onChange={(e) => setInputText(e.target.value)}
                      onInput={(e) => {
                        e.target.style.height = 'auto';
                        e.target.style.height = `${Math.min(e.target.scrollHeight, 120)}px`;
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          if (inputText.trim()) handleSend(e);
                        }
                      }}
                      rows={1}
                      placeholder={sending ? "Enviando..." : isInternalNote ? "Escribe una nota interna..." : "Escribe un mensaje"}
                      disabled={sending}
                      className={`w-full bg-hover rounded-lg px-4 py-2.5 text-[15px] focus:outline-none disabled:opacity-50 transition-colors resize-none overflow-y-auto min-h-[44px] leading-relaxed ${
                        isInternalNote ? 'bg-yellow-900/20 text-yellow-500 placeholder-yellow-700/50' : 'text-[#e9edef] placeholder-gray-400'
                      }`}
                    />
                  </form>
                  {inputText.trim() ? (
                    <button 
                      onClick={handleSend}
                      disabled={sending}
                      className="text-gray-400 hover:text-white p-2 transition-colors"
                    >
                      <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 24 24"><path d="M1.101 21.757L23.8 12.028 1.101 2.3l.011 7.912 13.623 1.816-13.623 1.817-.011 7.912z"/></svg>
                    </button>
                  ) : (
                    <button className="text-gray-400 hover:text-white p-2 transition-colors">
                       <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 24 24"><path d="M11.999 14.942c2.001 0 3.531-1.53 3.531-3.531V4.35c0-2.001-1.53-3.531-3.531-3.531S8.469 2.35 8.469 4.35v7.061c0 2.001 1.53 3.531 3.53 3.531zm6.238-3.53c0 3.531-2.942 6.002-6.237 6.002s-6.237-2.471-6.237-6.002H3.761c0 4.001 3.178 7.297 7.061 7.885v3.884h2.354v-3.884c3.884-.588 7.061-3.884 7.061-7.885h-2.002z"/></svg>
                    </button>
                  )}
                </>
              ) : (
                <div className="flex-1 flex items-center justify-center text-[#e9edef] bg-[#182229] py-3 rounded-lg text-[14px]">
                  <svg className="w-5 h-5 mr-2 text-gray-400" fill="currentColor" viewBox="0 0 24 24"><path d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"></path></svg>
                  Línea Desconectada. Modo Lectura Activo.
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center text-gray-400 bg-surface z-10 border-l border-border">
            <svg className="w-32 h-32 mb-6 text-[#2a3942]" fill="currentColor" viewBox="0 0 24 24">
              <path d="M12 2C6.48 2 2 6.48 2 12c0 1.93.55 3.73 1.48 5.25L2 22l4.87-1.44C8.36 21.46 10.12 22 12 22c5.52 0 10-4.48 10-10S17.52 2 12 2zm-1 14h2v2h-2v-2zm1-3.5c-.83 0-1.5-.67-1.5-1.5S11.17 9.5 12 9.5c1.38 0 2 1 2 2 0 1.5-2 2-2 3.5h-2c0-2.5 2-3.5 2-5 0-2.21-1.79-4-4-4S6 7.79 6 10h2c0-1.1.9-2 2-2s2 .9 2 2c0 1.5-2 2-2 3.5z"/>
            </svg>
            <h1 className="text-3xl font-light text-[#e9edef] mb-3">Euroman CRM</h1>
            <p className="text-sm text-gray-400">Selecciona un chat de la lista izquierda o espera a recibir mensajes.</p>
          </div>
        )}
      </div>

      {/* Modal de Confirmación Custom */}
      {confirmDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm transition-all duration-300">
          <div className="bg-[#111b21] border border-border/50 p-6 rounded-2xl shadow-2xl w-[90%] max-w-md transform transition-all">
            <div className="flex flex-col items-center text-center">
              <div className="w-16 h-16 bg-primary/20 rounded-full flex items-center justify-center mb-4">
                <svg className="w-8 h-8 text-primary" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"></path>
                </svg>
              </div>
              <h3 className="text-xl font-semibold text-[#e9edef] mb-2">
                Confirmación requerida
              </h3>
              <p className="text-gray-300 mb-6 leading-relaxed text-sm">
                {confirmDialog.message}
              </p>
              
              {confirmDialog.withInput && (
                <input
                  type="text"
                  value={dialogInput}
                  onChange={(e) => setDialogInput(e.target.value)}
                  placeholder={confirmDialog.inputPlaceholder || "Escribe algo..."}
                  className="w-full bg-[#202c33] text-white px-4 py-2.5 rounded-lg mb-6 outline-none focus:ring-1 focus:ring-primary border border-transparent focus:border-primary transition-all text-sm"
                  autoFocus
                />
              )}

              <div className="flex justify-end gap-3 w-full">
                <button
                  onClick={() => setConfirmDialog(null)}
                  className="flex-1 px-4 py-2.5 rounded-xl font-medium text-gray-300 hover:bg-[#202c33] transition-colors"
                >
                  Cancelar
                </button>
                <button
                  onClick={async () => {
                    await confirmDialog.onConfirm(dialogInput);
                    setConfirmDialog(null);
                  }}
                  className="flex-1 px-4 py-2.5 rounded-xl font-medium bg-primary text-background hover:bg-opacity-90 transition-colors shadow-lg shadow-primary/30"
                >
                  Aceptar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Eliminar Mensaje (para mí / para todos) */}
      {deleteMessageTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm transition-all duration-300">
          <div className="bg-[#111b21] border border-border/50 p-6 rounded-2xl shadow-2xl w-[90%] max-w-md">
            <h3 className="text-lg font-semibold text-[#e9edef] mb-2">¿Eliminar mensaje?</h3>
            <p className="text-gray-400 text-sm mb-6">
              {deleteMessageTarget.tipo === 'outgoing'
                ? 'Puedes eliminarlo solo de tu CRM, o eliminarlo también del WhatsApp del teléfono para que el cliente ya no lo vea.'
                : 'Este mensaje lo envió el cliente: solo se puede quitar de tu CRM, WhatsApp no permite borrarlo de su teléfono.'}
            </p>
            <div className="flex flex-col gap-2">
              <button
                onClick={() => handleDeleteMessage(false)}
                disabled={deletingMessage}
                className="w-full px-4 py-2.5 rounded-xl font-medium text-gray-200 bg-[#202c33] hover:bg-[#2a3942] transition-colors disabled:opacity-50"
              >
                Eliminar solo para mí
              </button>
              {deleteMessageTarget.tipo === 'outgoing' && (
                <button
                  onClick={() => handleDeleteMessage(true)}
                  disabled={deletingMessage}
                  className="w-full px-4 py-2.5 rounded-xl font-medium text-white bg-red-600 hover:bg-red-700 transition-colors disabled:opacity-50"
                >
                  Eliminar para todos
                </button>
              )}
              <button
                onClick={() => setDeleteMessageTarget(null)}
                disabled={deletingMessage}
                className="w-full px-4 py-2.5 rounded-xl font-medium text-gray-400 hover:bg-[#202c33] transition-colors disabled:opacity-50"
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Imagen en Pantalla Completa (Lightbox Carrusel) */}
      {fullscreenMedia && (() => {
        const { url, index, imgs } = fullscreenMedia;
        const total = imgs?.length || 1;
        const baseUrl = (import.meta.env.VITE_API_URL || 'http://localhost:3000/api').replace('/api','');
        const goTo = (newIdx) => {
          const clamped = Math.max(0, Math.min(newIdx, total - 1));
          const m = imgs[clamped];
          setFullscreenMedia({ url: `${baseUrl}${m.archivoUrl}`, index: clamped, imgs });
        };
        return (
          <div
            className="fixed inset-0 z-[60] flex items-center justify-center bg-black/92 backdrop-blur-sm"
            onKeyDown={(e) => {
              if (e.key === 'Escape') setFullscreenMedia(null);
              if (e.key === 'ArrowLeft') goTo(index - 1);
              if (e.key === 'ArrowRight') goTo(index + 1);
            }}
            tabIndex={0}
            ref={el => el && el.focus()}
          >
            {/* Cerrar */}
            <button
              onClick={() => setFullscreenMedia(null)}
              className="absolute top-4 right-4 md:top-6 md:right-6 text-white/70 hover:text-white p-2 bg-black/50 hover:bg-black/80 rounded-full transition-all z-10"
            >
              <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12"/></svg>
            </button>

            {/* Descargar */}
            <a
              href={url}
              download
              target="_blank"
              rel="noreferrer"
              className="absolute top-4 left-4 md:top-6 md:left-6 text-white/70 hover:text-white p-2 bg-black/50 hover:bg-black/80 rounded-full transition-all z-10"
              title="Descargar imagen"
            >
              <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>
            </a>

            {/* Contador */}
            {total > 1 && (
              <div className="absolute bottom-6 left-1/2 -translate-x-1/2 bg-black/60 text-white text-sm px-4 py-1.5 rounded-full z-10">
                {index + 1} / {total}
              </div>
            )}

            {/* Flecha izquierda */}
            {index > 0 && (
              <button
                onClick={() => goTo(index - 1)}
                className="absolute left-4 top-1/2 -translate-y-1/2 text-white/70 hover:text-white p-3 bg-black/50 hover:bg-black/80 rounded-full transition-all z-10"
              >
                <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 19l-7-7 7-7"/></svg>
              </button>
            )}

            {/* Imagen */}
            <div className="absolute inset-0 z-0 flex items-center justify-center overflow-hidden">
              <ZoomableImage url={url} />
            </div>

            {/* Flecha derecha */}
            {index < total - 1 && (
              <button
                onClick={() => goTo(index + 1)}
                className="absolute right-4 top-1/2 -translate-y-1/2 text-white/70 hover:text-white p-3 bg-black/50 hover:bg-black/80 rounded-full transition-all z-10"
              >
                <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 5l7 7-7 7"/></svg>
              </button>
            )}
          </div>
        );
      })()}

      {/* Modal de Reenviar Mensaje */}
      {forwardMessage && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm transition-all duration-300">
          <div className="bg-[#111b21] border border-border/50 rounded-2xl shadow-2xl w-[90%] max-w-md h-[80vh] flex flex-col overflow-hidden">
            <div className="p-4 border-b border-border bg-surface flex justify-between items-center">
              <h3 className="text-lg font-semibold text-[#e9edef]">
                {forwardMessage.multi ? `Reenviar ${selectedMsgIds.length} mensaje${selectedMsgIds.length !== 1 ? 's' : ''}` : 'Reenviar mensaje'}
              </h3>
              <button onClick={() => { setForwardMessage(null); setSelectedForwardChats([]); }} className="text-gray-400 hover:text-white">
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12"></path></svg>
              </button>
            </div>
            
            <div className="p-3 border-b border-border">
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                  <svg className="h-4 w-4 text-gray-400" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M8 4a4 4 0 100 8 4 4 0 000-8zM2 8a6 6 0 1110.89 3.476l4.817 4.817a1 1 0 01-1.414 1.414l-4.816-4.816A6 6 0 012 8z" clipRule="evenodd"></path></svg>
                </div>
                <input
                  type="text"
                  placeholder="Buscar contacto..."
                  value={forwardSearch}
                  onChange={(e) => setForwardSearch(e.target.value)}
                  className="w-full bg-[#202c33] text-[#e9edef] placeholder-gray-400 border border-transparent rounded-lg pl-10 pr-4 py-2 text-sm focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary transition-all"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-2">
              {filteredForwardChats.map(chat => (
                <div 
                  key={chat.id} 
                  onClick={() => {
                    if (selectedForwardChats.includes(chat.id)) {
                      setSelectedForwardChats(selectedForwardChats.filter(id => id !== chat.id));
                    } else {
                      setSelectedForwardChats([...selectedForwardChats, chat.id]);
                    }
                  }}
                  className="flex items-center p-3 hover:bg-[#202c33] rounded-lg cursor-pointer transition-colors"
                >
                  <div className={`w-5 h-5 rounded border flex items-center justify-center mr-3 ${selectedForwardChats.includes(chat.id) ? 'bg-primary border-primary' : 'border-gray-500'}`}>
                    {selectedForwardChats.includes(chat.id) && <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 13l4 4L19 7"></path></svg>}
                  </div>
                  <div className="w-10 h-10 rounded-full bg-[#202c33] flex items-center justify-center text-white font-bold mr-3 overflow-hidden">
                    {chat.contacto?.fotoPerfilUrl ? (
                      <img src={chat.contacto.fotoPerfilUrl} alt="Perfil" className="w-full h-full object-cover" />
                    ) : (
                      getContactDisplayName(chat.contacto).charAt(0).toUpperCase()
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-[#e9edef] font-medium truncate flex items-center gap-2">
                      <span className="truncate">{getContactDisplayName(chat.contacto)}</span>
                      {chat.contacto?.nombre?.startsWith('~') && (
                        <span className="text-xs text-gray-400 font-normal truncate max-w-[80px]">
                          {chat.contacto.nombre}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="p-4 border-t border-border bg-surface flex justify-between items-center">
              <span className="text-sm text-gray-400">{selectedForwardChats.length} seleccionados</span>
              <button 
                onClick={handleForwardMessage}
                disabled={selectedForwardChats.length === 0 || sending}
                className="bg-primary hover:bg-primary/90 text-white w-10 h-10 rounded-full flex items-center justify-center disabled:opacity-50 disabled:cursor-not-allowed transition-all"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M14 5l7 7m0 0l-7 7m7-7H3"></path></svg>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
