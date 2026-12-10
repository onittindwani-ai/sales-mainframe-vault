import { supabase } from '../db/client';
import { logger } from './logger';

export interface ColdLogEvent {
  leadId?: string | null;
  leadEmail?: string | null;
  eventType: string;
  channel?: 'sms' | 'email' | null;
  direction?: 'outbound' | 'inbound' | null;
  status?: 'success' | 'failed' | 'skipped' | 'error';
  stepKey?: string | null;
  tonality?: string | null;
  messageText?: string | null;
  aiPrompt?: string | null;
  aiResponseRaw?: string | null;
  httpMethod?: string | null;
  httpEndpoint?: string | null;
  httpRequestBody?: unknown;
  httpResponseStatus?: number | null;
  httpResponseBody?: unknown;
  errorMessage?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Fire-and-forget cold leads event logger.
 * Writes every cold lead action to cold_leads_logs in Supabase.
 * NEVER awaited - never blocks the calling flow. Never throws.
 *
 * Event types used across the system:
 *   sms_outbound_attempt        - before sending outbound SMS (scheduler)
 *   sms_outbound_sent           - outbound SMS sent successfully
 *   sms_outbound_failed         - outbound SMS send error
 *   sms_outbound_skipped        - lead already replied, skip outbound
 *   sms_step_advanced           - scheduler advanced to next step
 *   sms_sequence_complete       - all 3 SMS steps done
 *   sms_chatback_followup_attempt - before sending chatback followup SMS
 *   sms_chatback_followup_sent  - chatback followup SMS sent
 *   sms_chatback_followup_failed - chatback followup send error
 *   sms_inbound_received        - inbound SMS received from lead
 *   sms_chatback_reply_attempt  - before sending AI reply via SMS
 *   sms_chatback_reply_sent     - AI reply SMS sent successfully
 *   sms_chatback_reply_failed   - AI reply SMS send error
 *   email_inbound_received      - inbound email reply received from Instantly
 *   email_outbound_attempt      - before sending email reply via Instantly
 *   email_outbound_sent         - email reply sent successfully
 *   email_outbound_failed       - email reply send error
 *   instantly_enroll_attempt    - before enrolling lead in Instantly campaign
 *   instantly_enroll_success    - enrollment successful
 *   instantly_enroll_failed     - enrollment failed
 *   instantly_enroll_triggered  - enrollment called (from scheduler or chatback)
 *   instantly_fetch_uuid_attempt - fetching email UUID for reply threading
 *   instantly_fetch_uuid_result - UUID fetch result
 *   ai_request_attempt          - before calling AI server
 *   ai_response_received        - AI responded successfully
 *   ai_request_failed           - AI call failed
 *   booking_link_sent           - booking link sent to lead
 *   booking_attempt             - before calling routing server to book
 *   booking_success             - appointment booked successfully
 *   booking_failed              - appointment booking failed
 */
export function coldLog(event: ColdLogEvent): void {
  void supabase.rpc('cold_log_event', {
    p_lead_id:            event.leadId ?? null,
    p_lead_email:         event.leadEmail ?? null,
    p_event_type:         event.eventType,
    p_channel:            event.channel ?? null,
    p_direction:          event.direction ?? null,
    p_status:             event.status ?? null,
    p_step_key:           event.stepKey ?? null,
    p_tonality:           event.tonality ?? null,
    p_message_text:       event.messageText ?? null,
    p_ai_prompt:          event.aiPrompt ?? null,
    p_ai_response_raw:    event.aiResponseRaw ?? null,
    p_http_method:        event.httpMethod ?? null,
    p_http_endpoint:      event.httpEndpoint ?? null,
    p_http_request_body:  event.httpRequestBody != null
      ? (event.httpRequestBody as Record<string, unknown>)
      : null,
    p_http_response_status: event.httpResponseStatus ?? null,
    p_http_response_body: event.httpResponseBody != null
      ? (event.httpResponseBody as Record<string, unknown>)
      : null,
    p_error_message:      event.errorMessage ?? null,
    p_metadata:           event.metadata ?? null,
  }).then(({ error }) => {
    if (error) {
      logger.warn('coldLog: failed to write event', {
        eventType: event.eventType,
        leadId: event.leadId,
        error,
      });
    }
  });
}
