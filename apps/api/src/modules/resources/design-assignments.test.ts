import { hasPermission, resources, ROLE_CODES } from '@uni-nexus/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { save } from './service.js';

const { tx, transaction, audit } = vi.hoisted(() => ({
  tx: {
    workspace_members: { findFirst: vi.fn() },
    custom_requests: { findFirst: vi.fn() },
    design_tasks: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    notification_settings: { findFirst: vi.fn() },
    notifications: { create: vi.fn() },
  },
  transaction: vi.fn(),
  audit: vi.fn(),
}));
vi.mock('../../lib/prisma.js', () => ({ prisma: { $transaction: transaction } }));
vi.mock('../../services/audit.js', () => ({ audit }));

const resource = resources.find(({ key }) => key === 'design-tasks')!;
const staff = { role: 'STAFF', workspaceId: 5n, userId: 7n };
const assignment = { custom_request_id: '33', assigned_to_user_id: '8', notes: 'Buat model 3D.' };
const existing = {
  id: 29n,
  workspace_id: 5n,
  custom_request_id: 33n,
  assigned_to_user_id: 8n,
  status: 'PENDING',
};

beforeEach(() => {
  vi.resetAllMocks();
  transaction.mockImplementation((callback) => callback(tx));
  tx.workspace_members.findFirst.mockResolvedValue({ user_id: 8n });
  tx.custom_requests.findFirst.mockResolvedValue({ id: 33n, title: 'Dudukan telepon' });
  tx.design_tasks.findFirst.mockResolvedValue(existing);
  tx.design_tasks.create.mockImplementation(async ({ data }) => ({ ...existing, ...data }));
  tx.design_tasks.update.mockImplementation(async ({ data }) => ({ ...existing, ...data }));
  tx.notification_settings.findFirst.mockResolvedValue(null);
});

describe('design assignments', () => {
  it('lets all workspace roles submit and notifies only the assigned active member', async () => {
    expect(ROLE_CODES.every((role) => hasPermission(role, 'create_design_task'))).toBe(true);
    expect(hasPermission('UNKNOWN', 'create_design_task')).toBe(false);
    await save(resource, assignment, staff);

    expect(tx.workspace_members.findFirst).toHaveBeenCalledWith({
      where: {
        workspace_id: 5n,
        user_id: 8n,
        membership_status: 'ACTIVE',
        roles: { is_active: true },
        users: { is_active: true, account_status: 'ACTIVE' },
      },
    });
    expect(tx.design_tasks.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        assigned_to_user_id: 8n,
        custom_request_id: 33n,
        workspace_id: 5n,
        notes: assignment.notes,
      }),
    });
    expect(tx.notifications.create).toHaveBeenCalledExactlyOnceWith({
      data: {
        workspace_id: 5n,
        recipient_user_id: 8n,
        event_type: 'design_tasks.created',
        title: 'Tugas Desain 3D Baru',
        message: 'Kamu ditugaskan membuat desain 3D untuk Dudukan telepon.',
        entity_type: 'design_tasks',
        entity_id: 29n,
      },
    });
  });

  it('requires a valid assignee and rejects an advanced initial status for staff', async () => {
    await expect(save(resource, { custom_request_id: '33' }, staff)).rejects.toMatchObject({
      code: 'DESIGN_ASSIGNEE_REQUIRED',
    });
    await expect(
      save(resource, { ...assignment, status: 'COMPLETED' }, staff),
    ).rejects.toMatchObject({ status: 403 });
    tx.workspace_members.findFirst.mockResolvedValue(null);
    await expect(save(resource, assignment, staff)).rejects.toMatchObject({
      code: 'INVALID_REFERENCE',
    });
    expect(tx.design_tasks.create).not.toHaveBeenCalled();
    expect(tx.notifications.create).not.toHaveBeenCalled();
  });

  it('lets a staff assignee update progress while blocking updates by others and reassignment', async () => {
    const assignee = { ...staff, userId: 8n };
    await expect(save(resource, { status: 'IN_PROGRESS' }, staff, 29n)).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      save(resource, { assigned_to_user_id: '7', status: 'IN_PROGRESS' }, assignee, 29n),
    ).rejects.toMatchObject({ status: 403 });
    await expect(save(resource, { status: 'COMPLETED' }, assignee, 29n)).rejects.toMatchObject({
      status: 409,
    });
    await expect(save(resource, { status: 'IN_PROGRESS' }, assignee, 29n)).resolves.toMatchObject({
      status: 'IN_PROGRESS',
      started_at: expect.any(Date),
    });
    expect(tx.design_tasks.update).toHaveBeenCalledTimes(1);
  });

  it('notifies a replacement assignee without duplicating notifications for ordinary edits', async () => {
    const manager = { ...staff, role: 'CTO' };
    await save(resource, { notes: 'Ubah instruksi.' }, manager, 29n);
    expect(tx.notifications.create).not.toHaveBeenCalled();
    await save(resource, { assigned_to_user_id: '9' }, manager, 29n);
    expect(tx.notifications.create).toHaveBeenCalledExactlyOnceWith({
      data: expect.objectContaining({
        event_type: 'design_tasks.assigned',
        recipient_user_id: 9n,
        entity_id: 29n,
      }),
    });
  });
});
