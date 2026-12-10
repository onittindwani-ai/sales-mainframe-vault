import { Request, Response } from 'express';
import axios from 'axios';
import { logger } from '../../utils/logger';

let cachedHubId: string | null = null;

async function getHubPortalId(): Promise<string | null> {
  if (cachedHubId) return cachedHubId;
  const token = process.env.HUBSPOT_ACCESS_TOKEN;
  if (!token) return null;
  try {
    const res = await axios.get(`https://api.hubapi.com/oauth/v1/access-tokens/${token}`, { timeout: 8000 });
    cachedHubId = String((res.data as { hub_id: number }).hub_id);
    return cachedHubId;
  } catch {
    return null;
  }
}

// Normalize a phone number into multiple candidate formats HubSpot might store
function buildPhoneCandidates(raw: string): string[] {
  const digits = raw.replace(/\D/g, '');
  const candidates = new Set<string>();

  // E.164 variants
  if (digits.length === 10) {
    candidates.add(`+1${digits}`);
    candidates.add(`1${digits}`);
    candidates.add(digits);
    candidates.add(`(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`);
    candidates.add(`${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`);
  } else if (digits.length === 11 && digits.startsWith('1')) {
    const ten = digits.slice(1);
    candidates.add(`+${digits}`);
    candidates.add(digits);
    candidates.add(ten);
    candidates.add(`+1${ten}`);
    candidates.add(`(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}`);
    candidates.add(`${ten.slice(0, 3)}-${ten.slice(3, 6)}-${ten.slice(6)}`);
  } else {
    // Non-US or unusual format - add raw + E.164-prefixed
    candidates.add(raw.trim());
    candidates.add(digits);
    candidates.add(`+${digits}`);
  }

  return Array.from(candidates);
}

async function searchHubSpotByPhone(phone: string): Promise<string | null> {
  const token = process.env.HUBSPOT_ACCESS_TOKEN;
  if (!token) throw new Error('Missing HUBSPOT_ACCESS_TOKEN');

  const response = await axios.post(
    'https://api.hubapi.com/crm/v3/objects/contacts/search',
    {
      filterGroups: [
        { filters: [{ propertyName: 'phone', operator: 'EQ', value: phone }] },
        { filters: [{ propertyName: 'mobilephone', operator: 'EQ', value: phone }] },
      ],
      properties: ['phone', 'mobilephone', 'firstname', 'lastname'],
      limit: 1,
    },
    {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      timeout: 10000,
    },
  );

  const results = (response.data as { results: Array<{ id: string }> }).results;
  return results?.[0]?.id ?? null;
}

export async function lookupHubSpotContactByPhone(req: Request, res: Response): Promise<void> {
  const { phone } = req.body as { phone?: string };

  if (!phone || typeof phone !== 'string' || phone.trim() === '') {
    res.status(400).json({ success: false, error: 'phone is required' });
    return;
  }

  const candidates = buildPhoneCandidates(phone.trim());
  logger.info('hubspot-phone-lookup: searching', { rawPhone: phone, candidates });

  for (const candidate of candidates) {
    try {
      const contactId = await searchHubSpotByPhone(candidate);
      if (contactId) {
        const hubId = await getHubPortalId();
        const contactUrl = hubId
          ? `https://app.hubspot.com/contacts/${hubId}/contact/${contactId}`
          : null;
        logger.info('hubspot-phone-lookup: found', { rawPhone: phone, matchedFormat: candidate, contactId });
        res.json({ success: true, contactId, contactUrl, matchedFormat: candidate });
        return;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn('hubspot-phone-lookup: search error for candidate', { candidate, error: msg });
    }
  }

  logger.info('hubspot-phone-lookup: not found', { rawPhone: phone, candidatesTried: candidates.length });
  res.status(404).json({ success: false, error: 'No HubSpot contact found for that phone number', candidatesTried: candidates });
}
