/**
 * Turning a payment into a pending draw.
 *
 * Called from two places on purpose: the API, when the buyer's browser reports
 * its signature, and the settler's poll of the treasury account. If the browser
 * closes before reporting, the poll still finds the payment — nobody pays and
 * gets nothing because a tab crashed.
 */

import { eq } from 'drizzle-orm';

import { readPayment } from '../chain/solana.js';
import { db } from '../db/client.js';
import { draws, machines } from '../db/schema.js';

export type Ingested = { drawId: number; fresh: boolean } | { ignored: string };

export async function ingestPayment(signature: string): Promise<Ingested> {
  const [existing] = await db.select({ drawId: draws.drawId }).from(draws).where(eq(draws.paySig, signature));
  if (existing) return { drawId: existing.drawId, fresh: false };

  const pay = await readPayment(signature);
  if ('ignored' in pay) return pay;

  const [machine] = await db.select().from(machines).where(eq(machines.machineId, pay.machineId));
  if (!machine) return { ignored: `memo names machine ${pay.machineId}, which does not exist` };

  // The price must match exactly. An under- or over-payment is not a box; it is
  // left alone for a human to refund rather than guessed at.
  if (pay.amount !== machine.priceBase) {
    return { ignored: `paid ${pay.amount} base units, box price is ${machine.priceBase}` };
  }

  const [row] = await db
    .insert(draws)
    .values({
      paySig: signature,
      machineId: pay.machineId,
      user: pay.payer,
      clientSeed: pay.clientSeed,
      paidBase: pay.amount,
      // A payment that lands while the machine is off is refunded, not drawn.
      status: machine.active ? 'pending' : 'failed',
      openedAt: new Date(pay.blockTime * 1000),
    })
    .onConflictDoNothing({ target: draws.paySig })
    .returning({ drawId: draws.drawId });

  if (!row) {
    const [again] = await db.select({ drawId: draws.drawId }).from(draws).where(eq(draws.paySig, signature));
    return { drawId: again.drawId, fresh: false };
  }
  return { drawId: row.drawId, fresh: true };
}
