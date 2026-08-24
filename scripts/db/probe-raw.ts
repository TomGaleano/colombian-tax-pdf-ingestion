import { loadEnvFile } from '../../tests/setup-env.js';
loadEnvFile();

// Raw chat/completions call to see the actual gateway error
const body = {
  model: process.env.PROBE_MODEL ?? 'deepseek-v4-flash-vision-exp',
  messages: [{
    role: 'user',
    content: [
      { type: 'text', text: 'What color is this square? One word.' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' } },
    ],
  }],
};
const r = await fetch('https://opencode.ai/zen/go/v1/chat/completions', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENCODE_API_KEY}` },
  body: JSON.stringify(body),
});
console.log(r.status);
const t = await r.text();
console.log(t.slice(0, 400));
