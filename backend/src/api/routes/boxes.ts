import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { ingestPayment } from '../../services/boxes.js';

export async function registerBoxRoutes(app: FastifyInstance): Promise<void> {
  /**
   * The buyer's browser reports its payment signature and gets a draw id back.
   *
   * This only speeds things up. The settler also polls the treasury account,
   * so a payment whose report never arrives is still found and drawn.
   */
  app.post('/boxes', async (req) => {
    const { signature } = z.object({ signature: z.string().min(64).max(100) }).parse(req.body);

    const result = await ingestPayment(signature);
    if ('ignored' in result) {
      throw Object.assign(new Error(result.ignored), { statusCode: 422 });
    }
    return { drawId: result.drawId };
  });
}
