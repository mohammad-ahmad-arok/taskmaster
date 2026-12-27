const { Server } = require('socket.io');
const { allowsOrigin, corsOptions } = require('../config/http');
const { authenticate } = require('../services/session');
const chat = require('../services/chat');
const presence = require('./presenceStore');
const { logActivity } = require('../utils/activityLogger');

function initSockets(httpServer) {
  const io = new Server(httpServer, {
    cors: corsOptions,
    allowRequest: (req, callback) => callback(null, allowsOrigin(req.headers.origin)),
  });
  presence.attachIO(io);
  require('./updates').attach(io);
  chat.attachBroadcast(async message => {
    const sockets = await io.in('chat:' + message.channel).fetchSockets();
    await Promise.all(sockets.map(async socket => {
      try {
        const actor = await authenticate(socket.handshake.auth?.token);
        await chat.membership(actor, message.channel);
        socket.emit('chat:message', message);
      } catch {
        socket.leave('chat:' + message.channel);
      }
    }));
  });

  io.use(async (socket, next) => {
    try {
      socket.user = await authenticate(socket.handshake.auth?.token);
      next();
    } catch {
      next(new Error('Authentication required'));
    }
  });

  io.on('connection', socket => {
    const { roleTable, id: roleId, email } = socket.user;
    socket.join('user:' + roleTable + ':' + roleId);
    const audit = actionType => logActivity({ roleTable, roleId, actorName: email, actionType });
    if (presence.markOnline(roleTable, roleId)) audit('online');

    const expire = setTimeout(() => socket.disconnect(true), Math.max(0, socket.user.exp * 1000 - Date.now()));
    socket.use(async (packet, next) => {
      try {
        socket.user = await authenticate(socket.handshake.auth?.token);
        next();
      } catch {
        socket.disconnect(true);
      }
    });

    socket.on('presence:request-snapshot', () => {
      presence.getAll((err, rows) => {
        if (!err) socket.emit('presence:snapshot', rows);
      });
    });
    function chatEvent(event, action) {
      socket.on(event, async (payload, ack) => {
        if (typeof ack !== 'function') return;
        try {
          const data = await action(payload || {});
          ack({ data: data ?? null });
        } catch (error) {
          ack({ error: error.expose ? error.message : 'Unexpected server error', status: error.expose ? error.status : 500 });
        }
      });
    }

    chatEvent('chat:subscribe', async ({ channel }) => {
      await chat.membership(socket.user, channel);
      await socket.join('chat:' + channel);
      return { channel };
    });
    chatEvent('chat:send', ({ channel, body }) => chat.send(socket.user, channel, body));
    chatEvent('chat:read', ({ channel, messageId }) => chat.read(socket.user, channel, messageId));
    socket.on('activity:ping', () => audit('task_view'));
    socket.on('disconnect', () => {
      clearTimeout(expire);
      if (presence.markOffline(roleTable, roleId)) audit('offline');
    });
  });

  return io;
}

module.exports = initSockets;
