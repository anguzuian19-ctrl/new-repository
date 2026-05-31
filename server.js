// backend_pesapal.js - Complete backend for Render.com
// Save as server.js

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const axios = require('axios');

const app = express();
app.use(cors());
app.use(express.json());

// ==================== ENVIRONMENT VARIABLES ====================
// Set these in Render.com dashboard:
// - PESAPAL_CONSUMER_KEY
// - PESAPAL_CONSUMER_SECRET
// - PESAPAL_CALLBACK_URL (your Render URL + /callback)
// ================================================================

const PESAPAL_URL = process.env.NODE_ENV === 'production'
  ? 'https://pay.pesapal.com/v3'
  : 'https://cybqa.pesapal.com/pesapalv3';

const payments = new Map();

// ==================== GET PESAPAL TOKEN ====================
async function getPesapalToken() {
  const response = await axios.post(
    `${PESAPAL_URL}/api/Auth/RequestToken`,
    {
      consumer_key: process.env.PESAPAL_CONSUMER_KEY,
      consumer_secret: process.env.PESAPAL_CONSUMER_SECRET
    },
    { headers: { 'Content-Type': 'application/json' } }
  );
  return response.data.token;
}

// ==================== SUBMIT ORDER ====================
async function submitOrder(phone, amount, reference, callbackUrl) {
  const token = await getPesapalToken();
  
  let formattedPhone = phone;
  if (formattedPhone.startsWith('0')) formattedPhone = '256' + formattedPhone.substring(1);
  if (!formattedPhone.startsWith('256')) formattedPhone = '256' + formattedPhone;
  
  const orderData = {
    id: reference,
    currency: 'UGX',
    amount: amount,
    description: 'WiFi Internet Access - 24 hours',
    callback_url: callbackUrl,
    billing_address: {
      phone_number: formattedPhone,
      email_address: 'customer@example.com',
      country_code: 'UG'
    }
  };
  
  const response = await axios.post(
    `${PESAPAL_URL}/api/Transactions/SubmitOrderRequest`,
    orderData,
    {
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json'
      }
    }
  );
  
  return {
    order_tracking_id: response.data.order_tracking_id,
    redirect_url: response.data.redirect_url
  };
}

// ==================== CHECK TRANSACTION STATUS ====================
async function checkTransactionStatus(orderTrackingId) {
  const token = await getPesapalToken();
  
  const response = await axios.get(
    `${PESAPAL_URL}/api/Transactions/GetTransactionStatus?orderTrackingId=${orderTrackingId}`,
    {
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json'
      }
    }
  );
  
  return response.data;
}

// ==================== API ENDPOINTS ====================

// 1. Initiate payment (called by ESP32)
app.post('/api/initiate-payment', async (req, res) => {
  const { phone, amount } = req.body;
  const reference = `WIFI_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
  
  console.log(`💰 Payment: ${phone} - UGX ${amount}`);
  
  try {
    const callbackUrl = `${process.env.PESAPAL_CALLBACK_URL}/callback`;
    const result = await submitOrder(phone, amount, reference, callbackUrl);
    
    payments.set(reference, {
      status: 'PENDING',
      phone: phone,
      amount: amount,
      orderTrackingId: result.order_tracking_id,
      createdAt: Date.now()
    });
    
    res.json({ success: true, transactionRef: reference });
  } catch (error) {
    console.error('Payment error:', error.response?.data || error.message);
    res.status(500).json({ success: false, message: error.response?.data?.message || error.message });
  }
});

// 2. Callback endpoint (Pesapal redirects here after payment)
app.get('/callback', async (req, res) => {
  const { OrderTrackingId, OrderMerchantReference } = req.query;
  
  console.log(`📞 Callback: ${OrderTrackingId}`);
  
  try {
    const status = await checkTransactionStatus(OrderTrackingId);
    
    const payment = payments.get(OrderMerchantReference);
    if (payment) {
      payment.status = status.payment_status_description === 'COMPLETED' ? 'COMPLETED' : 'PENDING';
      payments.set(OrderMerchantReference, payment);
    }
    
    res.send(`
      <!DOCTYPE html>
      <html>
      <head><title>Payment Complete</title></head>
      <body style="text-align:center;font-family:Arial;padding:50px;">
        <h1 style="color:green;">✅ Payment Successful!</h1>
        <p>Your internet access has been activated.</p>
        <p>You can close this window and continue using the internet.</p>
      </body>
      </html>
    `);
  } catch (error) {
    res.send('<h1>Payment Error</h1><p>Please contact support.</p>');
  }
});

// 3. Status endpoint (ESP32 polls this)
app.get('/api/status', (req, res) => {
  const { ref } = req.query;
  const payment = payments.get(ref);
  
  if (!payment) return res.json({ paid: false, status: 'NOT_FOUND' });
  res.json({ paid: payment.status === 'COMPLETED', status: payment.status });
});

// 4. Whitelist endpoint (ESP32 exposes paid devices)
app.get('/api/whitelist', (req, res) => {
  // This will be called by ESP32's internal endpoint
  // For now, return empty - ESP32 handles its own whitelist
  res.json({ whitelist: [] });
});

// Clean up expired pending payments
setInterval(() => {
  const now = Date.now();
  for (const [ref, payment] of payments.entries()) {
    if (payment.status === 'PENDING' && now - payment.createdAt > 10 * 60 * 1000) {
      payments.delete(ref);
    }
  }
}, 60 * 60 * 1000);

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🚀 Backend running on port ${PORT}`);
});
