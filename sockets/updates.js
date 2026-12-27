// Private invalidations only. Clients retrieve the payload through authenticated APIs.
let server;
function attach(io) { server = io; }
function signal(table, id, topic) {
  server?.to('user:' + table + ':' + id).emit('workspace:changed', { topic });
}
module.exports = { attach, signal };
