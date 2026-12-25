const { authenticate } = require('../services/session');

module.exports = async (req, res, next) => {
  const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
  req.user = await authenticate(token);
  next();
};
