/**
 * The single typed client for the backend.
 *
 * `regionBlocked` is surfaced rather than thrown: a 451 means boxes are not
 * available where the visitor is, which the interface should state plainly
 * rather than retry.
 */

import { useQuery } from '@tanstack/react-query';

const BASE = (import.meta.env.VITE_API_URL ?? 'http://localhost:3000').replace(/\/$/, '');

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }

  get regionBlocked(): boolean {
    return this.status === 451;
  }
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { headers: { accept: 'application/json' } });
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      /* keep the status line */
    }
    throw new ApiError(res.status, message);
  }
  return (await res.json()) as T;
}

async function post<T>(path: string, body: unknown, adminToken?: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      // Only ever supplied by an operator typing it into the admin page. It is
      // never bundled: a VITE_-prefixed token would ship to every visitor.
      ...(adminToken ? { 'x-admin-token': adminToken } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const b = (await res.json()) as { error?: string };
      if (b.error) message = b.error;
    } catch {
      /* keep the status line */
    }
    throw new ApiError(res.status, message);
  }
  return (await res.json()) as T;
}

// ------------------------------------------------------------------- types

export interface TierPool {
  tier: number;
  name: string;
  depth: number;
  works: number;
}

export interface MachineView {
  machineId: number;
  name: string;
  price: string;
  priceBase: string;
  active: boolean;
  version: number;
  oddsPpm: number[];
  publishedEv: { ratio: number; display: string };
  fairness: {
    commitment: string | null;
    seedsRemaining: number | null;
    rootCommitment: string | null;
    commitSig: string | null;
    construction: string;
    verify: string;
  };
  pools: TierPool[];
  payTo: string | null;
  usdcMint: string;
}

export interface DrawRow {
  drawId: number;
  holder: string | null;
  tier: number | null;
  tierName: string | null;
  workId: string | null;
  title: string | null;
  serial: number | null;
  certId: number | null;
  mark: string | null;
  slabUrl: string | null;
  settledAt: string | null;
}

export interface CollectionRow {
  artworkId: number;
  workId: string;
  title: string;
  tier: number;
  tierName: string;
  grade: string | null;
  editionCap: number;
  minted: number;
  mark: string;
  acquired: boolean;
  slabUrl: string | null;
  imageUrl: string | null;
}

export interface WorkView extends CollectionRow {
  deskBid: string;
  navExpiresAt: string;
  provenance: unknown;
  edition: { serial: number; holder: string; redeemed: boolean }[];
}

export interface CertificateView {
  certId: number;
  artworkId: number;
  workId: string;
  title: string;
  tier: number;
  tierName: string;
  grade: string | null;
  serial: number;
  editionCap: number;
  owner: string;
  shares: number;
  mark: string;
  deskBid: string;
  mintValue: string;
  redeemed: boolean;
  sellable: boolean;
  drawId: number;
  mintedAt: string;
  slabUrl: string | null;
  imageUrl: string | null;
  order: { orderNo: number; status: string } | null;
}

export interface VaultView {
  owner: string;
  count: number;
  markTotal: string;
  deskTotal: string;
  certificates: (Omit<CertificateView, 'owner' | 'order' | 'sellable'> & {
    deskBid: string;
  })[];
}

export interface Transparency {
  pulls: number;
  collectors: number;
  certificates: number;
  physicalClaims: number;
  odds: {
    tier: number;
    name: string;
    publishedPpm: number;
    publishedPct: string;
    observed: number;
    observedPct: string | null;
  }[];
  caveat: string;
  note: string;
}

export interface VerifyView {
  drawId: number;
  status: string;
  note?: string;
  paySig?: string;
  refundSig?: string | null;
  clientSeed?: string;
  priorCommitment?: string;
  openedAt?: string;
  inputs?: {
    serverSeed: string;
    clientSeed: string;
    priorCommitment: string;
    drawId: number;
  };
  derivation?: {
    entropy: string;
    formula: string;
    tierFrom: string;
    workFrom: string;
  };
  result?: {
    tier: number;
    tierName: string;
    artworkId: number;
    workId: string | null;
    title: string | null;
    slabUrl: string | null;
    serial: number;
  };
  checks?: { sealValid: boolean; tierMatches: boolean; note: string };
  onChain?: { paySig: string; commitSig: string | null; rootCommitment: string | null; how: string };
}

export interface Stats {
  pulls: number;
  certificates: number;
  works: number;
  redeemed: number;
}

export interface Funds {
  deskFloat: string | null;
  reserve: string | null;
  treasury: string | null;
  paidOutByDesk: string;
  note: string;
}

// ------------------------------------------------------------------- hooks

const MACHINE = Number(import.meta.env.VITE_MACHINE_ID ?? 1);

export const useMachine = () =>
  useQuery({ queryKey: ['machine', MACHINE], queryFn: () => get<MachineView>(`/machines/${MACHINE}`) });

export const useDraws = (limit = 50) =>
  useQuery({
    queryKey: ['draws', limit],
    queryFn: () => get<DrawRow[]>(`/draws?limit=${limit}`),
    staleTime: 5_000,
    refetchInterval: 10_000,
  });

export const useStats = () => useQuery({ queryKey: ['stats'], queryFn: () => get<Stats>('/stats') });

export const useTransparency = () =>
  useQuery({ queryKey: ['transparency'], queryFn: () => get<Transparency>('/transparency') });

export const useFunds = () => useQuery({ queryKey: ['funds'], queryFn: () => get<Funds>('/funds') });

export const useCollection = (tier?: number) =>
  useQuery({
    queryKey: ['collection', tier],
    queryFn: () => get<CollectionRow[]>(`/collection?limit=600${tier ? `&tier=${tier}` : ''}`),
  });

export const useWork = (workId: string | undefined) =>
  useQuery({
    queryKey: ['work', workId],
    queryFn: () => get<WorkView>(`/works/${workId}`),
    enabled: Boolean(workId),
  });

export const useCertificate = (certId: string | number | undefined) =>
  useQuery({
    queryKey: ['cert', certId],
    queryFn: () => get<CertificateView>(`/certificates/${certId}`),
    enabled: Boolean(certId),
  });

export const useVault = (owner: string | undefined) =>
  useQuery({
    queryKey: ['vault', owner],
    queryFn: () => get<VaultView>(`/vault/${owner}`),
    enabled: Boolean(owner),
  });

export const useVerify = (drawId: string | number | undefined) =>
  useQuery({
    queryKey: ['verify', drawId],
    queryFn: () => get<VerifyView>(`/verify/${drawId}`),
    enabled: Boolean(drawId),
    // While a draw is pending this is the page someone is staring at.
    refetchInterval: (q) => (q.state.data?.status === 'settled' ? false : 2_000),
  });

export const useDeskQuote = (certId: number | undefined) =>
  useQuery({
    queryKey: ['quote', certId],
    queryFn: () =>
      get<{ certId: number; mark: string; bid: string; bidPct: string; sellable: boolean; reason: string | null }>(
        `/desk/quote/${certId}`,
      ),
    enabled: Boolean(certId),
  });

export const useTap = (workId?: string, serial?: string) =>
  useQuery({
    queryKey: ['tap', workId, serial],
    queryFn: () =>
      get<{
        certId: number;
        workId: string;
        title: string;
        serial: number;
        editionCap: number;
        owner: string;
        redeemed: boolean;
        verifyAt: string;
      }>(`/tap/${workId}/${serial}`),
    enabled: Boolean(workId && serial),
  });

export const api = { get, post };
