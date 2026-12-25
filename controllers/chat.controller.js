const chat = require('../services/chat');
exports.channels = async (req, res) => res.json({ data: await chat.channels(req.user) });
exports.history = async (req, res) => res.json({ data: await chat.history(req.user, req.params.channel, req.query) });
exports.send = async (req, res) => res.status(201).json({ data: await chat.send(req.user, req.params.channel, req.body?.body) });
exports.read = async (req, res) => {
  await chat.read(req.user, req.params.channel, req.body?.messageId);
  res.json({ success: true });
};
exports.unread = async (req, res) => res.json({ data: { count: await chat.unread(req.user, req.params.channel) } });
