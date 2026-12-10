import { Request, Response } from 'express';
import { supabase } from '../../db/client';
import { logger } from '../../utils/logger';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

interface HubSpotResult {
  id?: string;
  properties?: {
    email?: string;
    firstname?: string;
    lastname?: string;
    [key: string]: unknown;
  };
  url?: string;
}

interface HubSpotPayloadItem {
  results?: HubSpotResult[];
  [key: string]: unknown;
}

export async function leadLookup(req: Request, res: Response): Promise<void> {
  try {
    // Accept array or single object
    const body = req.body as HubSpotPayloadItem | HubSpotPayloadItem[];
    const item: HubSpotPayloadItem = Array.isArray(body) ? (body[0] ?? {}) : body;
    const result: HubSpotResult = item?.results?.[0] ?? {};

    const hubspotVid   = result.id?.trim() || '';
    const email        = result.properties?.email?.trim() || '';
    const contactUrl   = result.url?.trim() || '';
    const firstName    = result.properties?.firstname?.trim() || '';
    const lastName     = result.properties?.lastname?.trim() || '';
    const contactName  = [firstName, lastName].filter(Boolean).join(' ');

    logger.info('lead-lookup: request received', { hubspotVid, email, contactUrl, contactName });

    // Strategy 1: hubspot_contact_vid
    if (hubspotVid) {
      const { data } = await supabase
        .from('leads')
        .select('*')
        .eq('hubspot_contact_vid', hubspotVid)
        .limit(1)
        .maybeSingle();
      if (data) {
        logger.info('lead-lookup: matched by hubspot_contact_vid', { hubspotVid });
        res.json(data);
        return;
      }
    }

    // Strategy 2: email
    if (email) {
      const { data } = await supabase
        .from('leads')
        .select('*')
        .ilike('email', email)
        .limit(1)
        .maybeSingle();
      if (data) {
        logger.info('lead-lookup: matched by email', { email });
        res.json(data);
        return;
      }
    }

    // Strategy 3: hubspot_contact_url
    if (contactUrl) {
      const { data } = await supabase
        .from('leads')
        .select('*')
        .eq('hubspot_contact_url', contactUrl)
        .limit(1)
        .maybeSingle();
      if (data) {
        logger.info('lead-lookup: matched by hubspot_contact_url', { contactUrl });
        res.json(data);
        return;
      }
    }

    // Strategy 4: contact_name (case-insensitive)
    if (contactName) {
      const { data } = await supabase
        .from('leads')
        .select('*')
        .ilike('contact_name', contactName)
        .limit(1)
        .maybeSingle();
      if (data) {
        logger.info('lead-lookup: matched by contact_name', { contactName });
        res.json(data);
        return;
      }
    }

    logger.info('lead-lookup: no match found', { hubspotVid, email, contactUrl, contactName });
    res.json([]);
  } catch (err: unknown) {
    logger.error('lead-lookup: error', { error: getErrorMessage(err) });
    res.json([]);
  }
}
