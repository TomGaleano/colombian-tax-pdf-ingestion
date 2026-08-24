import { loadEnvFile } from '../../tests/setup-env.js';
loadEnvFile();
import { generateText } from 'ai';
import { createVisionModel } from '../../src/infrastructure/llm/model-client.js';
import { PNG } from 'pngjs';

// Tiny 64x64 red square
const png = new PNG({ width: 64, height: 64 });
for (let i = 0; i < png.data.length; i += 4) {
  png.data[i] = 200; png.data[i+1] = 30; png.data[i+2] = 30; png.data[i+3] = 255;
}
const buf = PNG.sync.write(png);
console.log('tiny png b64 len:', buf.toString('base64').length);

try {
  const r = await generateText({
    model: createVisionModel(process.env.OPENCODE_API_KEY!),
    messages: [{ role: 'user', content: [
      { type: 'text', text: 'What color is this square? One word.' },
      { type: 'image', image: buf },
    ]}],
  });
  console.log('VISION OK:', r.text.slice(0, 100));
} catch (e) {
  console.log('TINY VISION FAILED:', (e as Error).message.slice(0, 300));
}
