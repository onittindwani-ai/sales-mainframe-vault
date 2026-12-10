import axios from 'axios';
import { logger } from '../utils/logger';

const HUBSPOT_BASE_URL = 'https://api.hubapi.com';

export interface HubSpotContact {
  id: string;
  properties: Record<string, string | null>;
}

export interface CallLogData {
  duration: number;
  body: string;
  status: string;
  direction: string;
  subject: string;
}

export interface SmsLogData {
  body: string;
  direction: string;
}

export interface NoteData {
  body: string;
}

function getAuthHeader(): Record<string, string> {
  const token = process.env.HUBSPOT_ACCESS_TOKEN;
  if (!token) throw new Error('Missing env var: HUBSPOT_ACCESS_TOKEN');
  return { Authorization: `Bearer ${token}` };
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export async function getContactByPhone(
  phone: string,
): Promise<HubSpotContact | null> {
  logger.debug('getContactByPhone', { phone });
  try {
    const response = await axios.post(
      `${HUBSPOT_BASE_URL}/crm/v3/objects/contacts/search`,
      {
        filterGroups: [
          {
            filters: [
              { propertyName: 'phone', operator: 'EQ', value: phone },
            ],
          },
          {
            filters: [
              { propertyName: 'mobilephone', operator: 'EQ', value: phone },
            ],
          },
        ],
        limit: 1,
      },
      { headers: getAuthHeader(), timeout: 10000 },
    );
    const results = (response.data as { results: HubSpotContact[] }).results;
    return results.length > 0 ? (results[0] ?? null) : null;
  } catch (error: unknown) {
    logger.error('getContactByPhone failed', { phone, error });
    throw new Error(`getContactByPhone failed: ${getErrorMessage(error)}`);
  }
}

export async function getContactByEmail(
  email: string,
): Promise<HubSpotContact | null> {
  logger.debug('getContactByEmail', { email });
  try {
    const response = await axios.post(
      `${HUBSPOT_BASE_URL}/crm/v3/objects/contacts/search`,
      {
        filterGroups: [
          {
            filters: [
              { propertyName: 'email', operator: 'EQ', value: email },
            ],
          },
        ],
        limit: 1,
      },
      { headers: getAuthHeader(), timeout: 10000 },
    );
    const results = (response.data as { results: HubSpotContact[] }).results;
    return results.length > 0 ? (results[0] ?? null) : null;
  } catch (error: unknown) {
    logger.error('getContactByEmail failed', { email, error });
    throw new Error(`getContactByEmail failed: ${getErrorMessage(error)}`);
  }
}

export async function getContactById(
  vid: string,
): Promise<HubSpotContact | null> {
  logger.debug('getContactById', { vid });
  try {
    const response = await axios.get(
      `${HUBSPOT_BASE_URL}/crm/v3/objects/contacts/${vid}`,
      { headers: getAuthHeader(), timeout: 10000 },
    );
    return response.data as HubSpotContact;
  } catch (error: unknown) {
    logger.error('getContactById failed', { vid, error });
    throw new Error(`getContactById failed: ${getErrorMessage(error)}`);
  }
}

/**
 * Fetch company name and website from HubSpot contact properties.
 * Checks all known property names for both fields.
 * Returns "Not Provided" for any field that cannot be found.
 */
export async function getContactCompanyAndWebsite(vid: string): Promise<{
  companyName: string;
  website: string;
}> {
  const companyProps = ['company', 'hs_company_name', 'company_name', 'name'];
  const websiteProps = ['website', 'hs_website_url', 'website_url'];
  const allProps = [...companyProps, ...websiteProps].join(',');

  try {
    const response = await axios.get(
      `${HUBSPOT_BASE_URL}/crm/v3/objects/contacts/${vid}?properties=${allProps}`,
      { headers: getAuthHeader(), timeout: 10000 },
    );
    const props = (response.data as HubSpotContact).properties;

    const companyName =
      companyProps.map((p) => props[p]).find((v) => v && v.trim()) ?? 'Not Provided';
    const website =
      websiteProps.map((p) => props[p]).find((v) => v && v.trim()) ?? 'Not Provided';

    logger.debug('getContactCompanyAndWebsite', { vid, companyName, website });
    return { companyName, website };
  } catch (error: unknown) {
    logger.warn('getContactCompanyAndWebsite failed, using Not Provided', { vid, error: getErrorMessage(error) });
    return { companyName: 'Not Provided', website: 'Not Provided' };
  }
}

export async function updateContactProperties(
  vid: string,
  properties: Record<string, string | number | boolean | null>,
): Promise<void> {
  logger.debug('updateContactProperties', { vid });
  try {
    await axios.patch(
      `${HUBSPOT_BASE_URL}/crm/v3/objects/contacts/${vid}`,
      { properties },
      { headers: getAuthHeader(), timeout: 10000 },
    );
  } catch (error: unknown) {
    logger.error('updateContactProperties failed', { vid, error });
    throw new Error(`updateContactProperties failed: ${getErrorMessage(error)}`);
  }
}

export async function logCallActivity(
  vid: string,
  callData: CallLogData,
): Promise<string> {
  logger.debug('logCallActivity', { vid });
  try {
    const createResponse = await axios.post(
      `${HUBSPOT_BASE_URL}/crm/v3/objects/calls`,
      {
        properties: {
          hs_call_duration: callData.duration,
          hs_call_body: callData.body,
          hs_call_status: callData.status,
          hs_call_direction: callData.direction,
          hs_call_title: callData.subject,
          hs_timestamp: new Date().toISOString(),
        },
      },
      { headers: getAuthHeader(), timeout: 10000 },
    );

    const callObj = createResponse.data as { id: string };
    const callId = callObj.id;

    // Associate the call object with the contact using the v3 batch API.
    // fromObjectType=calls, toObjectType=contacts
    await axios.post(
      `${HUBSPOT_BASE_URL}/crm/v3/associations/calls/contacts/batch/create`,
      { inputs: [{ from: { id: callId }, to: { id: vid }, type: 'call_to_contact' }] },
      { headers: getAuthHeader(), timeout: 10000 },
    );

    return callId;
  } catch (error: unknown) {
    logger.error('logCallActivity failed', { vid, error });
    throw new Error(`logCallActivity failed: ${getErrorMessage(error)}`);
  }
}

export async function logNoteActivity(
  vid: string,
  noteText: string,
): Promise<string> {
  logger.debug('logNoteActivity', { vid });
  try {
    const createResponse = await axios.post(
      `${HUBSPOT_BASE_URL}/crm/v3/objects/notes`,
      {
        properties: {
          hs_note_body: noteText,
          hs_timestamp: new Date().toISOString(),
        },
      },
      { headers: getAuthHeader(), timeout: 10000 },
    );

    const noteObj = createResponse.data as { id: string };
    const noteId = noteObj.id;

    await axios.post(
      `${HUBSPOT_BASE_URL}/crm/v3/associations/notes/contacts/batch/create`,
      { inputs: [{ from: { id: noteId }, to: { id: vid }, type: 'note_to_contact' }] },
      { headers: getAuthHeader(), timeout: 10000 },
    );

    return noteId;
  } catch (error: unknown) {
    logger.error('logNoteActivity failed', { vid, error });
    throw new Error(`logNoteActivity failed: ${getErrorMessage(error)}`);
  }
}

export async function logSmsActivity(
  vid: string,
  smsData: SmsLogData,
): Promise<string> {
  logger.debug('logSmsActivity', { vid });
  try {
    const response = await axios.post(
      `${HUBSPOT_BASE_URL}/engagements/v1/engagements`,
      {
        engagement: {
          active: true,
          type: 'NOTE',
          timestamp: Date.now(),
        },
        associations: {
          contactIds: [vid],
        },
        metadata: {
          body: `[SMS ${smsData.direction}] ${smsData.body}`,
        },
      },
      { headers: getAuthHeader(), timeout: 10000 },
    );

    const data = response.data as { engagement?: { id: unknown } };
    return String(data.engagement?.id ?? '');
  } catch (error: unknown) {
    logger.error('logSmsActivity failed', { vid, error });
    throw new Error(`logSmsActivity failed: ${getErrorMessage(error)}`);
  }
}

interface PropertyDefinition {
  name: string;
  label: string;
  type: string;
  fieldType: string;
  options?: Array<{ label: string; value: string; displayOrder: number }>;
}

export async function createMqlContactProperties(): Promise<void> {
  logger.debug('createMqlContactProperties');

  const properties: PropertyDefinition[] = [
    {
      name: 'mql_campaign_status',
      label: 'MQL Campaign Status',
      type: 'enumeration',
      fieldType: 'select',
      options: [
        { label: 'Not Started', value: 'not_started', displayOrder: 0 },
        { label: 'Active', value: 'active', displayOrder: 1 },
        { label: 'Completed', value: 'completed', displayOrder: 2 },
        { label: 'Replied', value: 'replied', displayOrder: 3 },
        { label: 'Booked', value: 'booked', displayOrder: 4 },
      ],
    },
    { name: 'mql_last_channel_used', label: 'MQL Last Channel Used', type: 'string', fieldType: 'text' },
    { name: 'mql_last_contacted_at', label: 'MQL Last Contacted At', type: 'datetime', fieldType: 'date' },
    { name: 'mql_total_touch_count', label: 'MQL Total Touch Count', type: 'number', fieldType: 'number' },
    { name: 'mql_call_count', label: 'MQL Call Count', type: 'number', fieldType: 'number' },
    { name: 'mql_sms_count', label: 'MQL SMS Count', type: 'number', fieldType: 'number' },
    { name: 'mql_email_count', label: 'MQL Email Count', type: 'number', fieldType: 'number' },
    { name: 'mql_replied', label: 'MQL Replied', type: 'bool', fieldType: 'booleancheckbox' },
    { name: 'mql_reply_channel', label: 'MQL Reply Channel', type: 'string', fieldType: 'text' },
    { name: 'mql_appointment_booked', label: 'MQL Appointment Booked', type: 'bool', fieldType: 'booleancheckbox' },
    { name: 'mql_sequence_completed_at', label: 'MQL Sequence Completed At', type: 'datetime', fieldType: 'date' },
    { name: 'mql_ai_notes', label: 'MQL AI Notes', type: 'string', fieldType: 'textarea' },
    { name: 'mql_current_step', label: 'MQL Current Step', type: 'string', fieldType: 'text' },
    { name: 'mql_server_lead_id', label: 'MQL Server Lead ID', type: 'string', fieldType: 'text' },
  ];

  const results = await Promise.allSettled(
    properties.map((prop) =>
      axios.post(
        `${HUBSPOT_BASE_URL}/crm/v3/properties/contacts`,
        {
          name: prop.name,
          label: prop.label,
          type: prop.type,
          fieldType: prop.fieldType,
          groupName: 'contactinformation',
          ...(prop.options ? { options: prop.options } : {}),
        },
        { headers: getAuthHeader(), timeout: 10000 },
      ),
    ),
  );

  results.forEach((result, index) => {
    const propName = properties[index]?.name ?? `property[${index}]`;
    if (result.status === 'rejected') {
      logger.warn('createMqlContactProperties: property creation failed', {
        property: propName,
        error: getErrorMessage(result.reason),
      });
    } else {
      logger.debug('createMqlContactProperties: property created', { property: propName });
    }
  });
}
