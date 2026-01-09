require('dotenv').config();
const express = require('express');
const bodyParser = require('body-parser');
const { WebClient } = require('@slack/web-api');
const { exec } = require('child_process');

const app = express();
app.use(bodyParser.urlencoded({ extended: true }));
app.use(bodyParser.json());

const slackToken = process.env.SLACK_BOT_TOKEN;
const slack = new WebClient(slackToken);

const INTERVIEWS_CHANNEL_ID = process.env.INTERVIEWS_CHANNEL_ID;
const calendlyLink = process.env.CALENDLY_LINK;
const calendlyToken = process.env.CALENDLY_TOKEN;

// Helper function to extract payment info from summary
function extractPaymentInfo(text) {
  const paymentMatch = text.match(/PAYMENT:\s*([^\n]+)/i);
  if (!paymentMatch) return { type: null, username: null };
  
  const paymentText = paymentMatch[1];
  
  if (paymentText.toLowerCase().includes('zelle')) {
    return { type: 'zelle', username: null };
  }
  
  if (paymentText.toLowerCase().includes('venmo')) {
    const venmoMatch = paymentText.match(/@([\w-]+)/);
    return { 
      type: 'venmo', 
      username: venmoMatch ? venmoMatch[1] : null 
    };
  }
  
  return { type: null, username: null };
}

// /claim-interview command
app.post('/slack/claim-interview', async (req, res) => {
  const { text, user_name } = req.body;
  const phone = text.trim();
  
  res.json({
    response_type: 'in_channel',
    text: `📞 Interview for ${phone} claimed by @${user_name}`
  });
});

// /send-cal command
app.post('/slack/send-cal', async (req, res) => {
  const { text, user_name, channel_id } = req.body;
  const phone = text.trim();
  
  res.json({
    response_type: 'in_channel',
    text: `📅 Sending Calendly link to ${phone} (claimed by @${user_name})...`
  });
  
  (async () => {
    try {
      const message = `Hi! This is ${user_name} from Homie. Please schedule your interview here: ${calendlyLink}`;
      
      const appleScript = `
        tell application "Messages"
          set targetService to 1st account whose service type = iMessage
          set targetBuddy to participant "${phone}" of targetService
          send "${message}" to targetBuddy
        end tell
      `;
      
      exec(`osascript -e '${appleScript.replace(/'/g, "'\\''")}'`, (error, stdout, stderr) => {
        if (error) {
          console.error('iMessage error:', error);
          slack.chat.postMessage({
            channel: channel_id,
            text: `❌ Failed to send iMessage to ${phone}: ${error.message}`
          });
        } else {
          console.log('iMessage sent to', phone);
          slack.chat.postMessage({
            channel: channel_id,
            text: `✅ Calendly link sent to ${phone} via iMessage`
          });
        }
      });
      
    } catch (error) {
      console.error('Error:', error);
      await slack.chat.postMessage({
        channel: channel_id,
        text: `❌ Error sending to ${phone}: ${error.message}`
      });
    }
  })();
});

// /pay command
app.post('/slack/pay', async (req, res) => {
  const { text, user_id } = req.body;
  const phone = text.trim();
  const phoneDigits = phone.replace(/[^\d]/g, '');
  
  res.json({
    response_type: 'ephemeral',
    text: `🔍 Looking up payment info for ${phone}...`
  });
  
  (async () => {
    try {
      const result = await slack.conversations.history({
        channel: INTERVIEWS_CHANNEL_ID,
        limit: 100
      });
      
      let paymentInfo = null;
      for (const message of result.messages) {
        if (message.text && (message.text.includes(phone) || message.text.includes(phoneDigits))) {
          paymentInfo = extractPaymentInfo(message.text);
          if (paymentInfo.type) break;
        }
      }
      
      if (!paymentInfo || !paymentInfo.type) {
        await slack.chat.postMessage({
          channel: user_id,
          text: `❌ Could not find payment info for ${phone}. Make sure the summary was posted to #user-interviews-sum.`
        });
        return;
      }
      
      if (paymentInfo.type === 'zelle') {
        await slack.chat.postMessage({
          channel: user_id,
          text: `❌ User ${phone} uses Zelle. Please pay them manually via Zelle.`
        });
        return;
      }
      
      if (!paymentInfo.username) {
        await slack.chat.postMessage({
          channel: user_id,
          text: `❌ Found Venmo for ${phone} but no @username. Please check the summary and pay manually.`
        });
        return;
      }
      
      const venmoLink = `venmo://paycharge?txn=pay&recipients=${paymentInfo.username}&note=Homie%20Interview%20Feedback&amount=10`;
      
      await slack.chat.postMessage({
        channel: user_id,
        text: `💸 *Venmo Payment*\n\nPay @${paymentInfo.username} $10:\n${venmoLink}\n\nClick the link on your phone or open Venmo manually.`
      });
      
    } catch (error) {
      console.error('Error:', error);
      await slack.chat.postMessage({
        channel: user_id,
        text: `❌ Error: ${error.message}`
      });
    }
  })();
});

// Temporary: List your Calendly event types
app.get('/calendly-events', async (req, res) => {
  try {
    const userResponse = await fetch('https://api.calendly.com/users/me', {
      headers: {
        'Authorization': `Bearer ${calendlyToken}`,
        'Content-Type': 'application/json'
      }
    });
    const userData = await userResponse.json();
    const userUri = userData.resource.uri;
    
    const eventsResponse = await fetch(`https://api.calendly.com/event_types?user=${userUri}`, {
      headers: {
        'Authorization': `Bearer ${calendlyToken}`,
        'Content-Type': 'application/json'
      }
    });
    const eventsData = await eventsResponse.json();
    
    res.json(eventsData);
  } catch (error) {
    res.json({ error: error.message });
  }
});

const PORT = 3000;
app.listen(PORT, () => {
  console.log(`Bot listening on port ${PORT}`);
});