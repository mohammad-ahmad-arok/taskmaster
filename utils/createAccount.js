const accounts = require('../services/accounts');
function createAccount(role, fields, callback) {
  accounts.create(role, fields).then(row => callback(null, row), callback);
}
module.exports = { createAccount };
