const PushSubscription = require('../models/pushSubscription.model');
const { allowedEndpoint, validKeys } = require('../services/pushEndpoints');

exports.subscribe = (req, res) => {
    const { id, roleTable } = req.user;
    const subscription = req.body;

    if (!allowedEndpoint(subscription?.endpoint) || !validKeys(subscription?.keys)) {
        return res.status(400).json({ error: 'بيانات الاشتراك في الإشعارات غير صالحة' });
    }

    PushSubscription.upsert(roleTable, id, subscription, (err) => {
        if (err) {
            console.error('Subscribe error:', err);
            return res.status(500).json({ error: 'تعذّر حفظ الاشتراك في الإشعارات' });
        }
        res.status(201).json({ success: true, message: 'تم الاشتراك في الإشعارات' });
    });
};

exports.unsubscribe = (req, res) => {
    const { id, roleTable } = req.user;

    PushSubscription.deleteByRecipient(roleTable, id, (err) => {
        if (err) return res.status(500).json({ error: 'تعذّر إلغاء الاشتراك في الإشعارات' });
        require('../sockets/updates').signal(roleTable, id, 'push-disabled');
        res.json({ success: true });
    });
};

exports.getVapidPublicKey = (req, res) => {
    res.json({ success: true, data: { publicKey: process.env.VAPID_PUBLIC_KEY } });
};
