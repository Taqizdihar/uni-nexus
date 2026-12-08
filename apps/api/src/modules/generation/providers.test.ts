import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGeminiProvider } from './providers.js';
import { inspectModel, validateGlb } from './mesh.js';

const modelUrl = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite';
const provider = createGeminiProvider('test-key', 'gemini-3.5-flash-lite');
const backupModel = 'gemini-3.8-flash';
const backupUrl = 'https://generativelanguage.googleapis.com/v1beta/models/' + backupModel;
const part = {
  shape: 'box',
  color: '#ffa500',
  position: { x: 0, y: 0.2, z: 0 },
  size: { x: 0.3, y: 0.4, z: 0.2 },
  rotation: { x: 0, y: 0, z: 0 },
};

const output = (parts: unknown[], finishReason = 'STOP') =>
  Response.json({
    candidates: [{ finishReason, content: { parts } }],
  });

afterEach(() => vi.unstubAllGlobals());

describe('Gemini 3D generation', () => {
  it('converts a structured response into a local GLB with real geometry', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        output([
          { thought: true, text: 'Excluded planning' },
          { text: JSON.stringify({ parts: [part] }) },
        ]),
      );
    vi.stubGlobal('fetch', fetch);
    const content = await provider.generate('Kotak oranye');
    validateGlb(content);
    const report = await inspectModel(content);
    expect(report).toMatchObject({ faces: 12, watertight: true });
    expect(report.height).toBe(400);
    const [url, request] = fetch.mock.calls[0];
    expect(url).toBe(modelUrl + ':generateContent');
    expect(request.headers['x-goog-api-key']).toBe('test-key');
    const payload = JSON.parse(request.body);
    expect(payload).toMatchObject({
      contents: [{ role: 'user', parts: [{ text: 'Kotak oranye' }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseJsonSchema: { type: 'object' },
      },
    });
    const parts = payload.generationConfig.responseJsonSchema.properties.parts;
    expect(parts).not.toHaveProperty('maxItems');
    expect(parts.items.properties.size.properties.x).not.toHaveProperty('minimum');
  });

  it('passes the reference image as inline media and supports requests without notes', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(output([{ text: JSON.stringify({ parts: [part] }) }]));
    vi.stubGlobal('fetch', fetch);
    const bytes = Buffer.from('reference fixture');
    const model = await provider.generate('', { bytes, mime: 'image/webp' });
    validateGlb(model);
    const payload = JSON.parse(fetch.mock.calls[0][1].body);
    expect(payload.contents).toEqual([
      {
        role: 'user',
        parts: [
          { text: expect.stringContaining('main object in the attached image') },
          { inlineData: { mimeType: 'image/webp', data: bytes.toString('base64') } },
        ],
      },
    ]);
  });

  it('rejects out-of-range geometry and model refusals', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(output([], 'SAFETY'))
        .mockResolvedValueOnce(
          output([
            {
              text: JSON.stringify({ parts: [{ ...part, size: { x: 0, y: 0.4, z: 0.2 } }] }),
            },
          ]),
        ),
    );
    await expect(provider.generate('prompt')).rejects.toThrow('menolak');
    await expect(provider.generate('prompt')).rejects.toThrow('di luar batas');
  });

  it('removes zero-area triangles from revolved shapes before export', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        output([
          {
            text: JSON.stringify({ parts: [{ ...part, shape: 'capsule' }] }),
          },
        ]),
      ),
    );
    const content = await provider.generate('Kapsul');
    await expect(inspectModel(content)).resolves.toMatchObject({
      invalidFaces: 0,
      watertight: true,
    });
  });

  it('checks model access without requesting a generation and reports quota separately', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ name: 'models/gemini-3.5-flash-lite' }))
      .mockResolvedValueOnce(
        Response.json({ error: { status: 'RESOURCE_EXHAUSTED' } }, { status: 429 }),
      );
    vi.stubGlobal('fetch', fetch);
    await provider.check();
    expect(fetch.mock.calls[0]).toEqual([modelUrl, expect.objectContaining({ method: 'GET' })]);
    await expect(provider.generate('prompt')).rejects.toMatchObject({
      message: expect.stringContaining('Kuota API Gemini'),
      retryable: true,
    });
  });

  it('keeps image data and the overall deadline when switching models after a capacity error', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(output([{ text: JSON.stringify({ parts: [part] }) }]));
    vi.stubGlobal('fetch', fetch);
    const resilient = createGeminiProvider('test-key', provider.model, backupModel);
    const model = await resilient.generate('Kotak oranye', {
      bytes: Buffer.from('image'),
      mime: 'image/png',
    });
    validateGlb(model);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      modelUrl + ':generateContent',
      backupUrl + ':generateContent',
    ]);
    expect(fetch.mock.calls[1][1].body).toBe(fetch.mock.calls[0][1].body);
    expect(fetch.mock.calls[1][1].signal).toBe(fetch.mock.calls[0][1].signal);
  });

  it('does not resend a request rejected for quota or one with an unknown outcome', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockRejectedValueOnce(new Error('Interrupted connection'));
    vi.stubGlobal('fetch', fetch);
    const resilient = createGeminiProvider('test-key', provider.model, backupModel);
    await expect(resilient.generate('Kotak')).rejects.toThrow('Kuota');
    await expect(resilient.generate('Kotak')).rejects.toThrow('Koneksi');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls.every(([url]) => url === modelUrl + ':generateContent')).toBe(true);
  });

  it('can check the backup model using metadata only', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ name: 'models/' + backupModel }));
    vi.stubGlobal('fetch', fetch);
    await createGeminiProvider('test-key', provider.model, backupModel).check();
    expect(fetch.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
      [modelUrl, 'GET'],
      [backupUrl, 'GET'],
    ]);
  });
});
