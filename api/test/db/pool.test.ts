import { describe, expect, it, vi } from 'vitest';
import { createPool } from '../../src/db/pool.js';

describe('createPool', () => {
  it('handles idle-client errors instead of crashing the process', async () => {
    const error = vi.fn();
    const pool = createPool('postgres://u:p@localhost:5432/x', { error });
    expect(pool.listenerCount('error')).toBeGreaterThan(0);
    const err = Object.assign(new Error('terminating connection (941) 555-1234'), { code: '57P01' });
    pool.emit('error', err);
    expect(error).toHaveBeenCalledWith({ code: '57P01' }, 'db.idle_client_error');
    await pool.end();
  });
  it('still listens when no logger is given', async () => {
    const pool = createPool('postgres://u:p@localhost:5432/x');
    expect(() => pool.emit('error', new Error('x'))).not.toThrow();
    await pool.end();
  });
});
