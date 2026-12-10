import { Request, Response } from 'express';
import axios from 'axios';
import { logger } from '../../utils/logger';

const HUBSPOT_BASE_URL = 'https://api.hubapi.com';
const PORTAL_ID = process.env.HUBSPOT_PORTAL_ID ?? '0000000';

const CONTACT_PROPERTIES = [
  'email', 'phone', 'mobilephone', 'firstname', 'lastname',
  'company', 'website', 'hs_object_id', 'createdate', 'lastmodifieddate',
  'call_transcript',
];

function getAuthHeader(): Record<string, string> {
  const token = process.env.HUBSPOT_ACCESS_TOKEN;
  if (!token) throw new Error('Missing env var: HUBSPOT_ACCESS_TOKEN');
  return { Authorization: `Bearer ${token}` };
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** Strip everything except digits */
function digitsOnly(phone: string): string {
  return phone.replace(/\D/g, '');
}

/**
 * Given a raw phone like "+15550100123", produce every format HubSpot might store:
 *   15550100123, +15550100123, 5550100123, (555) 010-0123, 555-010-0123, etc.
 */
function phoneVariants(raw: string): string[] {
  const digits = digitsOnly(raw);
  const variants = new Set<string>();

  variants.add(digits);
  variants.add(`+${digits}`);

  // strip leading country code 1 for US numbers
  if (digits.length === 11 && digits.startsWith('1')) {
    const ten = digits.slice(1);
    const area = ten.slice(0, 3);
    const mid  = ten.slice(3, 6);
    const last = ten.slice(6);
    variants.add(ten);
    variants.add(`+1${ten}`);
    variants.add(`(${area}) ${mid}-${last}`);
    variants.add(`${area}-${mid}-${last}`);
    variants.add(`${area}.${mid}.${last}`);
    variants.add(`1${ten}`);
  } else if (digits.length === 10) {
    const area = digits.slice(0, 3);
    const mid  = digits.slice(3, 6);
    const last = digits.slice(6);
    variants.add(`+1${digits}`);
    variants.add(`1${digits}`);
    variants.add(`(${area}) ${mid}-${last}`);
    variants.add(`${area}-${mid}-${last}`);
    variants.add(`${area}.${mid}.${last}`);
  }

  return Array.from(variants);
}

interface HubSpotContactRaw {
  id: string;
  properties: Record<string, string | null>;
  createdAt: string;
  updatedAt: string;
  archived: boolean;
}

function formatContact(c: HubSpotContactRaw) {
  return {
    id: c.id,
    properties: c.properties,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    archived: c.archived,
    url: `https://app.hubspot.com/contacts/${PORTAL_ID}/record/0-1/${c.id}`,
  };
}

async function searchOnePhoneBatch(
  values: string[],
): Promise<HubSpotContactRaw | null> {
  // One filterGroup per value, capped at 3 per HubSpot limit
  const filterGroups = values.slice(0, 3).map((v) => ({
    filters: [{ propertyName: 'phone', operator: 'EQ', value: v }],
  }));
  const resp = await axios.post(
    `${HUBSPOT_BASE_URL}/crm/v3/objects/contacts/search`,
    { filterGroups, properties: CONTACT_PROPERTIES, limit: 1 },
    { headers: getAuthHeader(), timeout: 10000 },
  );
  const results = (resp.data as { results: HubSpotContactRaw[] }).results;
  return results[0] ?? null;
}

async function searchByPhone(phone: string): Promise<HubSpotContactRaw | null> {
  const digits = digitsOnly(phone);

  // Build a small set of the most likely stored formats - keep well under 3/request
  const primaryFormats: string[] = [digits];
  if (digits.length === 11 && digits.startsWith('1')) {
    primaryFormats.push(`+${digits}`);
    primaryFormats.push(digits.slice(1)); // 10-digit without country code
  } else if (digits.length === 10) {
    primaryFormats.push(`+1${digits}`);
    primaryFormats.push(`1${digits}`);
  }

  // Search `phone` field with up to 3 formats
  const hit = await searchOnePhoneBatch(primaryFormats);
  if (hit) return hit;

  // Search `mobilephone` field with the same formats
  const mobileGroups = primaryFormats.slice(0, 3).map((v) => ({
    filters: [{ propertyName: 'mobilephone', operator: 'EQ', value: v }],
  }));
  const resp2 = await axios.post(
    `${HUBSPOT_BASE_URL}/crm/v3/objects/contacts/search`,
    { filterGroups: mobileGroups, properties: CONTACT_PROPERTIES, limit: 1 },
    { headers: getAuthHeader(), timeout: 10000 },
  );
  const results2 = (resp2.data as { results: HubSpotContactRaw[] }).results;
  return results2[0] ?? null;
}

async function searchByEmail(email: string): Promise<HubSpotContactRaw | null> {
  const resp = await axios.post(
    `${HUBSPOT_BASE_URL}/crm/v3/objects/contacts/search`,
    {
      filterGroups: [
        { filters: [{ propertyName: 'email', operator: 'EQ', value: email }] },
      ],
      properties: CONTACT_PROPERTIES,
      limit: 1,
    },
    { headers: getAuthHeader(), timeout: 10000 },
  );

  const results = (resp.data as { results: HubSpotContactRaw[] }).results;
  return results[0] ?? null;
}

async function createContact(
  email: string,
  phone: string,
  website: string,
): Promise<HubSpotContactRaw> {
  // Try with email first; if HubSpot rejects it (e.g. non-standard TLD), retry without email
  let created: HubSpotContactRaw;
  try {
    const resp = await axios.post(
      `${HUBSPOT_BASE_URL}/crm/v3/objects/contacts`,
      { properties: { email, phone, website } },
      { headers: getAuthHeader(), timeout: 10000 },
    );
    created = resp.data as HubSpotContactRaw;
  } catch (err: unknown) {
    const axiosErr = err as { response?: { status?: number; data?: unknown } };
    logger.warn('createContact: email rejected by HubSpot, retrying without email', {
      email,
      status: axiosErr?.response?.status,
      data: axiosErr?.response?.data,
    });
    // Retry without email
    const resp2 = await axios.post(
      `${HUBSPOT_BASE_URL}/crm/v3/objects/contacts`,
      { properties: { phone, website } },
      { headers: getAuthHeader(), timeout: 10000 },
    );
    created = resp2.data as HubSpotContactRaw;
  }
  // Newly created contacts don't return all properties - fetch full record
  const full = await axios.get(
    `${HUBSPOT_BASE_URL}/crm/v3/objects/contacts/${created.id}`,
    {
      params: { properties: CONTACT_PROPERTIES.join(',') },
      headers: getAuthHeader(),
      timeout: 10000,
    },
  );
  return full.data as HubSpotContactRaw;
}

export async function hubspotFindOrCreate(req: Request, res: Response): Promise<void> {
  const { email, phone, website } = req.body as {
    email?: string;
    phone?: string;
    website?: string;
  };

  if (!email || !phone) {
    res.status(400).json({ success: false, error: 'email and phone are required' });
    return;
  }

  try {
    // 1. Search by phone first (all format variants), then fall back to email
    let contact: HubSpotContactRaw | null = null;
    let found = false;

    contact = await searchByPhone(phone);
    if (!contact) {
      contact = await searchByEmail(email);
    }

    if (contact) {
      found = true;
      logger.info('hubspotFindOrCreate: contact found', { id: contact.id, email, phone });
    } else {
      // 2. Not found - create
      contact = await createContact(email, phone, website ?? '');
      logger.info('hubspotFindOrCreate: contact created', { id: contact.id, email, phone });
    }

    res.json({
      found,
      total: 1,
      results: [formatContact(contact)],
    });
  } catch (err: unknown) {
    logger.error('hubspotFindOrCreate failed', { email, phone, error: getErrorMessage(err) });
    res.status(500).json({ success: false, error: getErrorMessage(err) });
  }
}
