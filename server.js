const express = require('express');
const crypto = require('crypto');
const axios = require('axios');
const cors = require('cors');

const app = express();

app.use(cors({
  origin: ['https://chen-jiao.netlify.app', 'http://localhost:3000'],
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

app.use('/webhook', express.raw({ type: 'application/json' }));
app.use(express.json());

const FIREBASE_URL = 'https://orange-referral-ef702-default-rtdb.firebaseio.com';
const LINE_CHANNEL_SECRET = process.env.LINE_CHANNEL_SECRET;
const LINE_ACCESS_TOKEN = process.env.LINE_ACCESS_TOKEN;

// Verify LINE signature
function verifySignature(body, signature) {
  const hash = crypto.createHmac('SHA256', LINE_CHANNEL_SECRET)
    .update(body).digest('base64');
  return hash === signature;
}

// Firebase helpers
async function firebaseGet(path) {
  const res = await axios.get(`${FIREBASE_URL}${path}.json`);
  return res.data;
}

async function firebaseSet(path, data) {
  await axios.patch(`${FIREBASE_URL}${path}.json`, data);
}

async function firebasePost(path, data) {
  const res = await axios.post(`${FIREBASE_URL}${path}.json`, data);
  return res.data;
}

// Health check
app.get('/', (req, res) => res.json({ status: 'ok', service: '橙家居會員系統後端' }));

// LINE Webhook
app.post('/webhook', async (req, res) => {
  res.status(200).json({ status: 'ok' });

  const signature = req.headers['x-line-signature'];
  if (!verifySignature(req.body, signature)) return;

  let body;
  try { body = JSON.parse(req.body.toString()); } catch(e) { return; }

  for (const event of body.events) {
    if (event.type === 'follow') {
      const userId = event.source.userId;
      const timestamp = new Date().toISOString();
      try {
        // Get LINE profile
        const profile = await axios.get(`https://api.line.me/v2/bot/profile/${userId}`, {
          headers: { Authorization: `Bearer ${LINE_ACCESS_TOKEN}` }
        });
        const displayName = profile.data.displayName;

        // Store pending user
        await firebasePost('/pending_users', {
          userId,
          displayName,
          timestamp,
          matched: false
        });

        // Send welcome message
        await axios.post('https://api.line.me/v2/bot/message/push', {
          to: userId,
          messages: [{
            type: 'text',
            text: `歡迎加入橙家居！🧡\n\n請繼續在業務提供的頁面完成會員登記，填寫完成後您的帳號將自動與此LINE帳號綁定。`
          }]
        }, {
          headers: {
            'Authorization': `Bearer ${LINE_ACCESS_TOKEN}`,
            'Content-Type': 'application/json'
          }
        });
      } catch(e) {
        console.error('Follow event error:', e.message);
      }
    }
  }
});

// Get latest unmatched pending user (called after customer scans QR and fills form)
app.get('/api/pending-user', async (req, res) => {
  try {
    const data = await firebaseGet('/pending_users');
    if (!data) return res.json({ userId: null });

    const entries = Object.entries(data)
      .filter(([k, v]) => !v.matched)
      .sort((a, b) => new Date(b[1].timestamp) - new Date(a[1].timestamp));

    if (!entries.length) return res.json({ userId: null });

    const [key, user] = entries[0];
    // Mark as matched
    await firebaseSet(`/pending_users/${key}`, { matched: true });

    res.json({ userId: user.userId, displayName: user.displayName });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// Send LINE notification
app.post('/api/notify', async (req, res) => {
  const { lineUserId, memberName, type, amount, referrerName, expiryDate } = req.body;

  if (!lineUserId || !LINE_ACCESS_TOKEN) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  let message = '';
  if (type === 'order_complete') {
    message = `🎉 ${memberName} 您好！\n\n您推薦的朋友訂單已確認完成！\n\nNT$${amount.toLocaleString()} 獎勵金已發放至您的帳戶。\n\n📋 使用說明\n・消費滿 NT$20,000 即可折抵\n・最高折抵當日消費總額 20%\n・使用期限至 ${expiryDate}\n\n期待您再次蒞臨橙家居！🧡`;
  } else if (type === 'welcome') {
    message = `🎊 ${memberName} 您好！\n\n感謝您成為橙家居會員！\n\n您的 NT$1,500 獎勵金已存入帳戶。\n\n📋 使用說明\n・消費滿 NT$20,000 即可折抵\n・最高折抵當日消費總額 20%\n・使用期限至 ${expiryDate}\n\n期待您再次蒞臨橙家居！🧡`;
  }

  try {
    await axios.post('https://api.line.me/v2/bot/message/push', {
      to: lineUserId,
      messages: [{ type: 'text', text: message }]
    }, {
      headers: {
        'Authorization': `Bearer ${LINE_ACCESS_TOKEN}`,
        'Content-Type': 'application/json'
      }
    });
    res.json({ success: true });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
