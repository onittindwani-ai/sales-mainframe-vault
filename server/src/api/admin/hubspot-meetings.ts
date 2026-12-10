import { Request, Response } from 'express';
import { logger } from '../../utils/logger';

const HUBSPOT_TOKEN = process.env.HUBSPOT_ACCESS_TOKEN;
const MEETINGS_BASE_URL =
  'https://api.hubapi.com/crm/objects/2026-03/meeting?limit=100&associations=contacts&associations=companies&properties=hs_meeting_start_time';

interface HubSpotContact {
  id: string;
  type: string;
}

interface HubSpotMeeting {
  id: string;
  properties: {
    hs_createdate: string;
    hs_lastmodifieddate: string;
    hs_object_id: string;
    hs_meeting_start_time?: string;
  };
  associations?: {
    contacts?: { results: HubSpotContact[] };
    companies?: { results: HubSpotContact[] };
  };
}

interface HubSpotResponse {
  results: HubSpotMeeting[];
  paging?: {
    next?: {
      after: string;
      link: string;
    };
  };
}

async function fetchAllMeetings(): Promise<HubSpotMeeting[]> {
  if (!HUBSPOT_TOKEN) {
    throw new Error('HUBSPOT_ACCESS_TOKEN env var is not set');
  }

  const allMeetings: HubSpotMeeting[] = [];
  let nextUrl: string | null = MEETINGS_BASE_URL;

  while (nextUrl) {
    const response = await fetch(nextUrl, {
      headers: { Authorization: `Bearer ${HUBSPOT_TOKEN}` },
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`HubSpot API error ${response.status}: ${body}`);
    }

    const data = (await response.json()) as HubSpotResponse;
    allMeetings.push(...data.results);

    nextUrl = data.paging?.next?.link ?? null;
  }

  return allMeetings;
}

export async function getContactMeetingId(req: Request, res: Response): Promise<void> {
  const { hubspot_contact_vid } = req.body as { hubspot_contact_vid?: string };

  if (!hubspot_contact_vid) {
    res.status(400).json({ success: false, error: 'hubspot_contact_vid is required' });
    return;
  }

  const contactVid = String(hubspot_contact_vid);

  try {
    const allMeetings = await fetchAllMeetings();

    const now = Date.now();

    // Filter meetings that include this contact AND have a future start time
    const futureMeetingsForContact = allMeetings.filter((meeting) => {
      const contactMatches = meeting.associations?.contacts?.results.some(
        (c) => c.id === contactVid
      );
      if (!contactMatches) return false;

      const startTime = meeting.properties.hs_meeting_start_time;
      if (!startTime) return false;

      return new Date(startTime).getTime() > now;
    });

    if (futureMeetingsForContact.length === 0) {
      res.json({ success: true, data: null, message: 'No upcoming meetings found for this contact' });
      return;
    }

    // Pick the nearest upcoming meeting
    const nearest = futureMeetingsForContact.reduce((closest, meeting) => {
      const meetingTime = new Date(meeting.properties.hs_meeting_start_time!).getTime();
      const closestTime = new Date(closest.properties.hs_meeting_start_time!).getTime();
      return meetingTime < closestTime ? meeting : closest;
    });

    res.json({
      success: true,
      data: {
        contact_vid: contactVid,
        meeting_id: nearest.id,
        meeting_start_time: nearest.properties.hs_meeting_start_time,
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    logger.error('getContactMeetingId failed', { err, contactVid });
    res.status(500).json({ success: false, error: message });
  }
}
