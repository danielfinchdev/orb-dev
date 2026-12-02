// the «Auto» permission level (src/domain/security/guard.mjs) and its switch in the chats and in Ajustes.
export default {
  'msg.guard.diskWipe': 'borra o formatea un disco, o cambia el arranque del PC',
  'msg.guard.credentials': 'toca credenciales personales (claves SSH, navegadores, sesiones de los agentes o el almacén de Windows), que Orb no permite',
  'msg.guard.otherSecret': 'lee secretos de otro proyecto (.env, claves o certificados), que Orb no permite',
  'msg.guard.outside': 'escribe fuera de la carpeta del proyecto ({what})',
  'msg.guard.publishAsked': 'publica porque lo pediste en tu mensaje',
  'msg.guard.searchParent': 'busca dentro de una carpeta que contiene datos de Orb o credenciales personales, que Orb no permite',
  'msg.guard.checkpoint': 'borra la carpeta del proyecto, su historial de git o las fotos de Orb, que «Deshacer» no podría devolver',
  'msg.guard.ignoredFiles': 'borra archivos que git ignora (no están en la foto de «Deshacer»)',
  'msg.sessions.autoStopped': 'Orb ha parado el turno: el agente ejecutó por su cuenta algo que no está permitido ({why}).',
  'msg.sessions.autoAllowed': 'Auto: {what} ({why}). Se puede deshacer.',
  'msg.auto.notice': 'Los agentes trabajan sin preguntar dentro de la carpeta del proyecto y todo se puede deshacer. Siguen preguntando antes de publicar, enviar datos o salir de ella.',
  'auto.noticeTitle': 'Modo Auto activado',
  'auto.noticeAsk': 'Usar «Aceptar ediciones»',
  'msg.board.publishWords': 'publicar',
  'msg.scheduler.safetyDeletedShare': 'ha eliminado {deleted} de {total} archivos del proyecto ({pct} %)',
  'settings.autonomy': 'Permisos de los agentes'
};
