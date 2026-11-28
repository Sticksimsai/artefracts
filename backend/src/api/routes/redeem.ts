import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { db } from '../../db/client.js';
import { artworks, certificates, redemptions } from '../../db/schema.js';
import { verifyAction } from '../../services/auth.js';
import { usd } from '../../services/money.js';

const address = z.object({
  name: z.string().min(2).max(120),
  line1: z.string().min(3).max(200),
  line2: z.string().max(200).optional(),
  city: z.string().min(1).max(120),
  region: z.string().max(120).optional(),
  postcode: z.string().min(2).max(32),
  country: z.string().length(2),
  email: z.string().email().optional(),
});

export async function registerRedeemRoutes(app: FastifyInstance): Promise<void> {
  /**
   * Order the physical card.
   *
   * The $25 box price covers the card, the case, the chip, the COA and
   * worldwide postage; only import duty is excluded. At a redeemed common this
   * is thin or negative margin, which is a deliberate choice while volume is
   * low.
   *
   * The holder signs a message with their wallet. The certificate locks at
   * order time rather than at dispatch for a specific reason: otherwise a
   * holder could order a card and sell the certificate to the desk while it
   * was being printed, and we would ship a card for a certificate they no
   * longer own. Lock and order happen in one database transaction.
   */
  app.post('/redeem', async (req) => {
    const body = z
      .object({
        certId: z.number().int().positive(),
        owner: z.string().min(32).max(44),
        issuedAt: z.number().int(),
        signature: z.string().min(40),
        address,
      })
      .parse(req.body);

    verifyAction({ action: 'claim', certId: body.certId, owner: body.owner, issuedAt: body.issuedAt, signature: body.signature });

    const orderNo = await db.transaction(async (tx) => {
      const locked = await tx
        .update(certificates)
        .set({ redeemed: true })
        .where(
          and(
            eq(certificates.certId, body.certId),
            eq(certificates.owner, body.owner),
            eq(certificates.redeemed, false),
          ),
        )
        .returning({ certId: certificates.certId });
      if (locked.length === 0) {
        throw Object.assign(
          new Error('this wallet does not hold that certificate, or it has already been claimed'),
          { statusCode: 409 },
        );
      }
      const [row] = await tx
        .insert(redemptions)
        .values({ certId: body.certId, owner: body.owner, status: 'ordered', lockSig: body.signature, ...body.address })
        .returning({ orderNo: redemptions.orderNo });
      return row.orderNo;
    });

    return {
      orderNo,
      certId: body.certId,
      status: 'ordered',
      includes: ['card', 'case', 'NFC chip', 'signed COA', 'worldwide postage'],
      excludes: ['import duty'],
      note: 'Print on demand, next-day dispatch. The edition number lives on the COA and the chip.',
    };
  });

  /** Order status, for the holder. */
  app.get('/redeem/:certId', async (req) => {
    const certId = Number((req.params as { certId: string }).certId);
    const [row] = await db.select().from(redemptions).where(eq(redemptions.certId, certId));
    if (!row) return { certId, order: null };
    return {
      certId,
      order: {
        orderNo: row.orderNo,
        status: row.status,
        createdAt: row.createdAt,
        dispatchedAt: row.dispatchedAt,
        trackingRef: row.trackingRef,
      },
    };
  });

  /**
   * The fulfilment queue.
   *
   * Admin-only, and the token lives server-side. It is never prefixed `VITE_`
   * or `NEXT_PUBLIC_`: a build-time prefix puts the token in the client bundle,
   * where it is public.
   */
  app.get('/admin/redemptions', async (req) => {
    app.requireAdmin(req as never);

    const rows = await db
      .select({
        orderNo: redemptions.orderNo,
        certId: redemptions.certId,
        status: redemptions.status,
        name: redemptions.name,
        line1: redemptions.line1,
        line2: redemptions.line2,
        city: redemptions.city,
        region: redemptions.region,
        postcode: redemptions.postcode,
        country: redemptions.country,
        email: redemptions.email,
        chipUid: redemptions.chipUid,
        trackingRef: redemptions.trackingRef,
        createdAt: redemptions.createdAt,
        workId: artworks.workId,
        title: artworks.title,
        grade: artworks.grade,
        serial: certificates.serial,
        editionCap: artworks.editionCap,
        markBase: artworks.markBase,
      })
      .from(redemptions)
      .innerJoin(certificates, eq(redemptions.certId, certificates.certId))
      .innerJoin(artworks, eq(certificates.artworkId, artworks.artworkId))
      .orderBy(redemptions.orderNo);

    return rows.map((r) => ({
      ...r,
      mark: usd(r.markBase),
      markBase: undefined,
      // What the fulfilment pass needs, in order: pick the work's card, encode
      // the chip, sign the COA, seal, post.
      pack: {
        card: `${r.workId}-front`,
        coa: `coa-${String(r.certId).padStart(4, '0')}`,
        chipPayload: `/t/${r.workId}/${r.serial}`,
      },
    }));
  });

  app.post('/admin/redemptions/:orderNo', async (req) => {
    app.requireAdmin(req as never);
    const orderNo = Number((req.params as { orderNo: string }).orderNo);
    const body = z
      .object({
        status: z.enum(['ordered', 'printing', 'dispatched', 'delivered', 'cancelled']),
        chipUid: z.string().max(64).optional(),
        trackingRef: z.string().max(128).optional(),
      })
      .parse(req.body);

    const [row] = await db
      .update(redemptions)
      .set({
        status: body.status,
        chipUid: body.chipUid,
        trackingRef: body.trackingRef,
        dispatchedAt: body.status === 'dispatched' ? new Date() : undefined,
      })
      .where(eq(redemptions.orderNo, orderNo))
      .returning({ orderNo: redemptions.orderNo, status: redemptions.status });

    if (!row) throw Object.assign(new Error('no such order'), { statusCode: 404 });
    return row;
  });
}
