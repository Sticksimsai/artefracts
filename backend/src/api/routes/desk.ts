import { randomUUID } from 'node:crypto';

import { PublicKey } from '@solana/web3.js';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { decodeCertificate, decodeConfig, usd } from '../../chain/accounts.js';
import { fetchAccount, instructions, pdas, send, signer } from '../../chain/solana.js';
import { db } from '../../db/client.js';
import { artworks, certificates, deskTrades } from '../../db/schema.js';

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
    const bid = (mark * BigInt(BID_BPS)) / 10_000n;

    return {
      certId,
      mark: usd(mark),
      bid: usd(bid),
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
   * The desk signs and pays; the holder does not pay a fee. Three separate
   * outages in the original came from the desk route signing with a key that no
   * longer held the role, so the role is checked against on-chain config before
   * anything is attempted and the error says plainly what is wrong.
   */
  app.post('/desk/sell', async (req) => {
    const body = z
      .object({
        certId: z.number().int().positive(),
        seller: z.string().min(32),
        sellerUsdc: z.string().min(32),
      })
      .parse(req.body);

    const [row] = await db
      .select()
      .from(certificates)
      .innerJoin(artworks, eq(certificates.artworkId, artworks.artworkId))
      .where(eq(certificates.certId, body.certId));
    if (!row) throw Object.assign(new Error('no such certificate'), { statusCode: 404 });
    if (row.certificates.redeemed) {
      throw Object.assign(new Error('certificate is claimed and cannot be sold'), {
        statusCode: 409,
      });
    }

    const [certPda] = pdas.certificate(BigInt(body.certId));
    const onChain = await fetchAccount(certPda, decodeCertificate);
    if (!onChain) throw Object.assign(new Error('certificate not found on-chain'), { statusCode: 404 });
    if (onChain.owner.toBase58() !== body.seller) {
      throw Object.assign(new Error('seller does not hold this certificate'), { statusCode: 403 });
    }

    const desk = signer('DESK_SECRET_KEY');
    const [configPda] = pdas.config();
    const cfg = await fetchAccount(configPda, decodeConfig);
    if (cfg && cfg.desk.toBase58() !== desk.publicKey.toBase58()) {
      throw Object.assign(
        new Error(
          `DESK_SECRET_KEY (${desk.publicKey.toBase58()}) does not hold the desk role ` +
            `(on-chain desk is ${cfg.desk.toBase58()}). Grant the role or rotate the key.`,
        ),
        { statusCode: 503 },
      );
    }

    const mark = row.artworks.markBase * BigInt(row.certificates.shares);
    const paid = (mark * BigInt(BID_BPS)) / 10_000n;

    const sig = await send(
      [
        instructions.deskAcquire({
          desk: desk.publicKey,
          seller: new PublicKey(body.seller),
          certId: BigInt(body.certId),
          artworkId: row.artworks.artworkId,
          deskUsdc: new PublicKey(process.env.DESK_USDC_ACCOUNT!),
          sellerUsdc: new PublicKey(body.sellerUsdc),
          bidBps: BID_BPS,
        }),
      ],
      [desk],
    );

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

    await db
      .update(certificates)
      .set({ owner: desk.publicKey.toBase58() })
      .where(eq(certificates.certId, body.certId));

    return { certId: body.certId, paid: usd(paid), mark: usd(mark), sig };
  });
}
