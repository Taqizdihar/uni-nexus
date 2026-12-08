import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorHandler } from '../../lib/errors.js';
import { jsonReplacer } from '../../lib/serialization.js';
import { LocalStorageService } from '../../services/storage.js';
import { linkDesignAsset } from '../../services/design-links.js';
import { filesRouter } from './router.js';

const { tx, transaction } = vi.hoisted(() => ({
  tx: { design_assets: { create: vi.fn() } },
  transaction: vi.fn(),
}));
vi.mock('../../lib/prisma.js', () => ({ prisma: { $transaction: transaction } }));
vi.mock('../../services/audit.js', () => ({ audit: vi.fn() }));
vi.mock('../../services/design-links.js', () => ({ linkDesignAsset: vi.fn() }));

const bytes = Buffer.alloc(134);
bytes.writeUInt32LE(1, 80);
const file = { filename: 'contoh.stl', contentType: 'model/stl' };
const storageKey = '5/43c177cd-b840-41f9-9d67-6941da41adc9';

function appFor(role: string) {
  const app = express();
  app.set('json replacer', jsonReplacer);
  app.use((req, _res, next) => {
    req.auth = { userId: 7n, sessionId: 'test' };
    req.workspace = { id: 5n, role };
    next();
  });
  app.use('/files', filesRouter);
  app.use(errorHandler);
  return request(app);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(LocalStorageService.prototype, 'save').mockResolvedValue({
    key: storageKey,
    size: bytes.length,
  });
  vi.spyOn(LocalStorageService.prototype, 'remove').mockResolvedValue();
  transaction.mockImplementation((callback) => callback(tx));
  tx.design_assets.create.mockImplementation(async ({ data }) => ({ id: 29n, ...data }));
});

afterEach(() => vi.restoreAllMocks());

describe('design asset with a local file', () => {
  it('creates the asset with the validated STL metadata in one write', async () => {
    const response = await appFor('3D_DESIGNER')
      .post('/files/design-assets')
      .field('metadata', JSON.stringify({ asset_type: 'STL' }))
      .attach('file', bytes, file)
      .expect(201);
    expect(response.body.data).toMatchObject({
      id: '29',
      file_name: 'contoh.stl',
      asset_type: 'STL',
      file_size_bytes: '134',
    });
    expect(response.body.data).not.toHaveProperty('object_key');
    expect(tx.design_assets.create).toHaveBeenCalledExactlyOnceWith({
      data: expect.objectContaining({
        object_key: storageKey,
        mime_type: 'model/stl',
        uploaded_by_user_id: 7n,
        workspace_id: 5n,
      }),
    });
    expect(LocalStorageService.prototype.remove).not.toHaveBeenCalled();
    expect(linkDesignAsset).toHaveBeenCalledWith(
      tx,
      29n,
      expect.objectContaining({ workspaceId: 5n }),
    );
  });

  it('returns the field error and cleans up storage when metadata is invalid', async () => {
    const response = await appFor('3D_DESIGNER')
      .post('/files/design-assets')
      .field('metadata', JSON.stringify({ asset_type: 'STL', external_url: 'contoh.stl' }))
      .attach('file', bytes, file)
      .expect(422);
    expect(response.body.error.details).toContainEqual(
      expect.objectContaining({ path: 'external_url' }),
    );
    expect(LocalStorageService.prototype.remove).toHaveBeenCalledWith(storageKey);
    expect(tx.design_assets.create).not.toHaveBeenCalled();
  });

  it('rejects invalid contents before storage and keeps the existing design permission', async () => {
    await appFor('3D_DESIGNER')
      .post('/files/design-assets')
      .field('metadata', '{"asset_type":"STL"}')
      .attach('file', Buffer.from('not an STL'), file)
      .expect(422);
    await appFor('STAFF')
      .post('/files/design-assets')
      .field('metadata', '{"asset_type":"STL"}')
      .attach('file', bytes, file)
      .expect(403);
    expect(LocalStorageService.prototype.save).not.toHaveBeenCalled();
    expect(tx.design_assets.create).not.toHaveBeenCalled();
  });
});
