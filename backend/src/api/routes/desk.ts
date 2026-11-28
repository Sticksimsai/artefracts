import { randomUUID } from 'node:crypto';

import { PublicKey } from '@solana/web3.js';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { sendUsdc, signer } from '../../chain/solana.js';
import { db } from '../../db/client.js';
import { artworks, certificates, deskTrades } from '../../db/schema.js';
import { verifyAction } from '../../services/auth.js';
import { usd } from '../../services/money.js';

/** The published standing bid: 80% of mark, paid immediately. */
const BID_BPS = Number(process.env.DESK_BID_BPS ?? 8_000);

export async function registerDeskRoutes(app: FastifyInstance): Promise<void> {
  /** What the desk will pay, right now, for a given certificate. */
  app.get('/desk/quote/:certId', async (req) => {
    const certId = Number((req.params as { certId: string }).certId);
    const [row] = await db
      .select()
      .from(certificates)
      .innerJoin(artworks, eq(certificates.artworkId, artworks.artworkId))
      .where(eq(certificates.certId, certId));
    if (!row) throw Object.assign(new Error('no such certificate'), { statusCode: 404 });

    const mark = row.artworks.markBase * BigInt(row.certificates.shares);
    return {
      certId,
      mark: usd(mark),
      bid: usd((mark * BigInt(BID_BPS)) / 10_000n),
      bidBps: BID_BPS,
      bidPct: `${(BID_BPS / 100).toFixed(0)}%`,
      sellable: !row.certificates.redeemed,
      reason: row.certificates.redeemed
        ? 'This certificate has been claimed as a physical card and is locked to it.'
        : null,
    };
  });

  /**
   * Sell to the desk.
   *
   * The holder signs a message; the desk wallet sends them USDC. Ownership
   * moves to the desk in the database *before* the transfer is sent, under a
   * guard that only matches if the seller still owns it — so two simultaneous
   * requests cannot both be paid. If the transfer then fails, ownership is put
   * back.
   */
  app.post('/desk/sell', async (req) => {
    const body = z
      .object({
        certId: z.number().int().positive(),
        seller: z.string().min(32).max(44),
        issuedAt: z.number().int(),
        signature: z.string().min(40),
      })
      .parse(req.body);

    verifyAction({ action: 'sell', certId: body.certId, owner: body.seller, issuedAt: body.issuedAt, signature: body.signature });

    const [row] = await db
      .select()
      .from(certificates)
      .innerJoin(artworks, eq(certificates.artworkId, artworks.artworkId))
      .where(eq(certificates.certId, body.certId));
    if (!row) throw Object.assign(new Error('no such certificate'), { statusCode: 404 });
    if (row.certificates.redeemed) {
      throw Object.assign(new Error('certificate is claimed and cannot be sold'), { statusCode: 409 });
    }

    const desk = signer('DESK_SECRET_KEY');
    const deskKey = desk.publicKey.toBase58();

    const claimed = await db
      .update(certificates)
      .set({ owner: deskKey })
      .where(
        and(
          eq(certificates.certId, body.certId),
          eq(certificates.owner, body.seller),
          eq(certificates.redeemed, false),
        ),
      )
      .returning({ certId: certificates.certId });
    if (claimed.length === 0) {
      throw Object.assign(new Error('this wallet does not hold that certificate'), { statusCode: 403 });
    }

    const mark = row.artworks.markBase * BigInt(row.certificates.shares);
    const paid = (mark * BigInt(BID_BPS)) / 10_000n;

    let sig: string;
    try {
      sig = await sendUsdc(desk, new PublicKey(body.seller), paid, `artefracts:desk:${body.certId}`);
    } catch (err) {
      await db.update(certificates).set({ owner: body.seller }).where(eq(certificates.certId, body.certId));
      req.log.error(err, 'desk payout failed');
      throw Object.assign(
        new Error('The desk could not send the payment, so nothing changed. You still hold the certificate.'),
        { statusCode: 409 },
      );
    }

    await db.insert(deskTrades).values({
      id: randomUUID(),
      certId: body.certId,
      seller: body.seller,
      artworkId: row.artworks.artworkId,
      markBase: mark,
      bidBps: BID_BPS,
      paidBase: paid,
      sig,
    });

    return { certId: body.certId, paid: usd(paid), mark: usd(mark), sig };
  });
}
