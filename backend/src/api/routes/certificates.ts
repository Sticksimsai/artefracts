import { desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';

import { decodeCertificate, usd } from '../../chain/accounts.js';
import { fetchAccount, pdas } from '../../chain/solana.js';
import { db } from '../../db/client.js';
import { artworks, certificates, redemptions } from '../../db/schema.js';
import { TIER_NAMES } from './public.js';

export async function registerCertificateRoutes(app: FastifyInstance): Promise<void> {
  /** The vault: everything one wallet holds. */
  app.get('/vault/:owner', async (req) => {
    const { owner } = req.params as { owner: string };

    const rows = await db
      .select({
        certId: certificates.certId,
        artworkId: certificates.artworkId,
        serial: certificates.serial,
        shares: certificates.shares,
        mintValueBase: certificates.mintValueBase,
        redeemed: certificates.redeemed,
        mintedAt: certificates.mintedAt,
        drawId: certificates.drawId,
        workId: artworks.workId,
        title: artworks.title,
        tier: artworks.tier,
        grade: artworks.grade,
        markBase: artworks.markBase,
        editionCap: artworks.editionCap,
        slabUrl: artworks.slabUrl,
      })
      .from(certificates)
      .innerJoin(artworks, eq(certificates.artworkId, artworks.artworkId))
      .where(eq(certificates.owner, owner))
      .orderBy(desc(certificates.certId));

    const markTotal = rows.reduce((a, r) => a + r.markBase * BigInt(r.shares), 0n);

    return {
      owner,
      count: rows.length,
      markTotal: usd(markTotal),
      deskTotal: usd((markTotal * 80n) / 100n),
      certificates: rows.map((r) => ({
        certId: r.certId,
        // The artwork id is a DIFFERENT number from the certificate id, and
        // conflating them once showed collectors somebody else's artwork on
        // their own certificate. Both are returned, named, every time.
        artworkId: r.artworkId,
        workId: r.workId,
        title: r.title,
        tier: r.tier,
        tierName: TIER_NAMES[r.tier],
        grade: r.grade,
        serial: r.serial,
        editionCap: r.editionCap,
        shares: r.shares,
        mark: usd(r.markBase),
        deskBid: usd((r.markBase * 80n) / 100n),
        mintValue: usd(r.mintValueBase),
        redeemed: r.redeemed,
        drawId: r.drawId,
        mintedAt: r.mintedAt,
        slabUrl: r.slabUrl,
      })),
    };
  });

  /** One certificate — the `/c/{certId}` page. Reads chain state, not just the cache. */
  app.get('/certificates/:certId', async (req) => {
    const certId = Number((req.params as { certId: string }).certId);
    if (!Number.isInteger(certId) || certId < 1) {
      throw Object.assign(new Error('certificate id must be a positive integer'), {
        statusCode: 400,
      });
    }

    const [row] = await db
      .select()
      .from(certificates)
      .innerJoin(artworks, eq(certificates.artworkId, artworks.artworkId))
      .where(eq(certificates.certId, certId));
    if (!row) throw Object.assign(new Error('no such certificate'), { statusCode: 404 });

    const [certPda] = pdas.certificate(BigInt(certId));
    const onChain = await fetchAccount(certPda, decodeCertificate);

    const [order] = await db
      .select({ orderNo: redemptions.orderNo, status: redemptions.status })
      .from(redemptions)
      .where(eq(redemptions.certId, certId));

    const art = row.artworks;
    const cert = row.certificates;

    return {
      certId,
      artworkId: art.artworkId,
      workId: art.workId,
      title: art.title,
      tier: art.tier,
      tierName: TIER_NAMES[art.tier],
      grade: art.grade,
      serial: cert.serial,
      editionCap: art.editionCap,
      owner: onChain?.owner.toBase58() ?? cert.owner,
      shares: cert.shares,
      mark: usd(art.markBase),
      deskBid: usd((art.markBase * 80n) / 100n),
      mintValue: usd(cert.mintValueBase),
      /** Soulbound once claimed: provenance only means something if the record
       *  and the object cannot separate. */
      redeemed: onChain?.redeemed ?? cert.redeemed,
      sellable: !(onChain?.redeemed ?? cert.redeemed),
      drawId: cert.drawId,
      mintedAt: cert.mintedAt,
      slabUrl: art.slabUrl,
      imageUrl: art.imageUrl,
      pda: certPda.toBase58(),
      order: order ?? null,
      onChain: onChain
        ? { verified: true, mintValue: usd(onChain.mintValue), serial: onChain.serial }
        : { verified: false },
    };
  });

  /**
   * Certificate metadata, for wallets and marketplaces.
   *
   * The path parameter is a CERTIFICATE id. The image comes from the artwork it
   * points at, looked up through the certificate — never by using the number
   * directly as an artwork id. On launch day that exact shortcut showed people
   * another collector's artwork on their own certificate, which is worse than a
   * blank because it is not obviously wrong.
   */
  app.get('/meta/cert/:certId', async (req) => {
    const certId = Number((req.params as { certId: string }).certId);
    const [row] = await db
      .select()
      .from(certificates)
      .innerJoin(artworks, eq(certificates.artworkId, artworks.artworkId))
      .where(eq(certificates.certId, certId));
    if (!row) throw Object.assign(new Error('no such certificate'), { statusCode: 404 });

    const art = row.artworks;
    const cert = row.certificates;
    const base = process.env.PUBLIC_BASE_URL ?? 'https://artefracts.com';

    return {
      name: `${art.title} — ${art.workId} #${cert.serial}`,
      description:
        `Certificate ${certId}. A fragment of ${art.title} (${art.workId}), ` +
        `number ${cert.serial} of ${art.editionCap}. Marked at $${usd(art.markBase)}; ` +
        `the desk bids $${usd((art.markBase * 80n) / 100n)} for it at any time.` +
        (cert.redeemed ? ' Claimed as a physical card and permanently locked.' : ''),
      image: art.slabUrl ?? art.imageUrl,
      external_url: `${base}/c/${certId}`,
      attributes: [
        { trait_type: 'Class', value: TIER_NAMES[art.tier] },
        { trait_type: 'Grade', value: art.grade },
        { trait_type: 'Work', value: art.workId },
        { trait_type: 'Serial', value: cert.serial },
        { trait_type: 'Edition of', value: art.editionCap },
        { trait_type: 'Mark', value: `$${usd(art.markBase)}` },
        { trait_type: 'Claimed', value: cert.redeemed ? 'Yes' : 'No' },
      ],
    };
  });

  /** NFC tap target: `/t/{serial}` resolves a chip to its certificate. */
  app.get('/tap/:workId/:serial', async (req) => {
    const { workId, serial } = req.params as { workId: string; serial: string };
    const [art] = await db.select().from(artworks).where(eq(artworks.workId, workId));
    if (!art) throw Object.assign(new Error('unknown work'), { statusCode: 404 });

    const [cert] = await db
      .select()
      .from(certificates)
      .where(eq(certificates.artworkId, art.artworkId));
    const match =
      cert && cert.serial === Number(serial)
        ? cert
        : (
            await db
              .select()
              .from(certificates)
              .where(eq(certificates.artworkId, art.artworkId))
          ).find((c) => c.serial === Number(serial));

    if (!match) throw Object.assign(new Error('no certificate for that serial'), { statusCode: 404 });

    return {
      certId: match.certId,
      workId: art.workId,
      title: art.title,
      serial: match.serial,
      editionCap: art.editionCap,
      owner: `${match.owner.slice(0, 4)}…${match.owner.slice(-4)}`,
      redeemed: match.redeemed,
      /** A chip that proves itself: the tap resolves to the on-chain record,
       *  so the card and the certificate check each other. */
      verifyAt: `${process.env.PUBLIC_BASE_URL ?? 'https://artefracts.com'}/c/${match.certId}`,
    };
  });
}
