import { Router, Request, Response, NextFunction } from 'express';
import { handleTelnyxWebhook } from './webhooks/telnyx';
import { handleInstantlyWebhook } from './webhooks/instantly';
import { handleUltravoxWebhook } from './webhooks/ultravox';
import { getLeads, getLeadById } from './admin/leads';
import { getSmsSequences, updateSmsSequence, getEmailSequences, updateEmailSequence } from './admin/sequences';
import { getCadence, updateCadence } from './admin/cadence';
import { getLogs } from './admin/logs';
import { getDashboardStats } from './admin/analytics';
import { getConversations, getLeadConversation, getLeadCalls } from './admin/conversations';
import { getSmsAnalytics, getCallAnalytics, getInstantlyAnalytics, getDbEmailAnalytics, getMqlOutreachAnalytics } from './admin/analytics-extended';
import { getContactMeetingId } from './admin/hubspot-meetings';
import { getServerLogs } from './admin/server-logs';
import { getCallLogs } from './admin/call-logs';
import { triggerScheduler } from './admin/scheduler-trigger';
import { triggerBookingFollowup } from './admin/booking-followup-trigger';
import { triggerChatbackFollowup } from './admin/chatback-followup-trigger';
import { triggerDbCleanup } from './admin/db-cleanup-trigger';
import { triggerNoshowFollowup } from './admin/noshow-followup-trigger';
import { getPromptTemplates, updatePromptTemplate } from './admin/prompt-templates';
import { generateOutreachPlan } from './admin/generate-outreach-plan';
import { getCampaignConfig, updateCampaignConfig } from './admin/campaign-config';
import { listReplayBodies, replayWebhookByCallId, replayWebhookFromBody } from './admin/replay-webhook';
import { handleColdCallAnalysisWebhook } from './webhooks/cold-call-analysis';
import { handleNoshowCallAnalysis } from './webhooks/noshow-call-analysis';
import { handleTelnyxColdWebhook } from './webhooks/telnyx-cold';
import { handleInstantlyColdWebhook } from './webhooks/instantly-cold';
import { triggerColdSmsScheduler } from './admin/cold-sms-scheduler-trigger';
import { getColdSmsSequencesHandler, updateColdSmsSequenceHandler } from './admin/cold-sms-sequences-admin';
import { hubspotFindOrCreate } from './admin/hubspot-find-or-create';
import { triggerColdSmsChatbackFollowup } from './admin/cold-sms-chatback-followup-trigger';
import { triggerNoshowCallScheduler } from './admin/noshow-call-scheduler-trigger';
import { handleClosedLostCallAnalysis } from './webhooks/closed-lost-call-analysis';
import { handleTelnyxClosedLostWebhook } from './webhooks/telnyx-closed-lost';
import { handleInstantlyClosedLostWebhook } from './webhooks/instantly-closed-lost';
import { handleInstantlyNoshowWebhook } from './webhooks/instantly-noshow';
import { triggerClosedLostScheduler } from './admin/closed-lost-scheduler-trigger';
import { triggerClosedLostChatbackFollowup } from './admin/closed-lost-chatback-trigger';
import { triggerAppointmentReminders } from './admin/appointment-reminder-trigger';
import { triggerAppointmentSmsReminders } from './admin/appointment-sms-reminder-trigger';
import { triggerNoshowChatbackFollowup } from './admin/noshow-chatback-trigger';
import { handlePauseLead, handleResumeLead } from './webhooks/pause-lead';
import { getClosedLostPrompts, updateClosedLostPrompt, getClosedLostGeneratedSequences, regenerateClosedLostSequence } from './admin/closed-lost-sequences-admin';
import { getClosedLostCadenceHandler, updateClosedLostCadenceHandler } from './admin/closed-lost-cadence-admin';
import { generateClosedLostOutreachPlan } from './admin/generate-closed-lost-outreach-plan';
import { generateNoshowPlan } from './admin/generate-noshow-plan';
import { getNoshowPrompts, updateNoshowPrompt, getNoshowSequences, generateNoshowSequenceForRow } from './admin/noshow-sequences-admin';
import { getRateLimiter } from '../utils/cache';
import { logger } from '../utils/logger';
import { lookupHubSpotContactByPhone } from './admin/hubspot-phone-lookup';
import { leadLookup } from './admin/lead-lookup';
import { handleCheckAvailability, handleBookAppointment, handleCancelAppointment, handleRescheduleAppointment } from './webhooks/ultravox-tools';
import { handleWebRtcStartCall } from './webhooks/webrtc-start-call';
import { handleEmergencyPause, handleEmergencyResume } from './emergency';
import { cancelTestBooking } from './admin/cancel-test-booking';
import { requireApiSecret, requireWebhookSecret } from '../utils/auth';

async function rateLimitMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  const rl = getRateLimiter();
  if (!rl) { next(); return; }
  const ip = (req.headers['x-real-ip'] as string | undefined) ?? req.ip ?? 'unknown';
  try {
    const { success, limit, remaining } = await rl.limit(ip);
    res.setHeader('X-RateLimit-Limit', limit);
    res.setHeader('X-RateLimit-Remaining', remaining);
    if (!success) {
      res.status(429).json({ success: false, error: 'Too many requests - slow down' });
      return;
    }
  } catch (err) {
    logger.warn('rateLimitMiddleware error (skipping)', { err });
  }
  next();
}

// Webhook routes
export const webhookRouter = Router();
webhookRouter.use(requireWebhookSecret);
webhookRouter.post('/telnyx', handleTelnyxWebhook);
webhookRouter.post('/telnyx-cold', handleTelnyxColdWebhook);
webhookRouter.post('/instantly-email-events', handleInstantlyWebhook);
webhookRouter.post('/ultravox', handleUltravoxWebhook);
webhookRouter.post('/instantly-cold-email', handleInstantlyColdWebhook);
webhookRouter.post('/cold-call-analysis', handleColdCallAnalysisWebhook);
webhookRouter.post('/noshow-call-analysis', handleNoshowCallAnalysis);
webhookRouter.post('/closed-lost-call-analysis', handleClosedLostCallAnalysis);
webhookRouter.post('/telnyx-closed-lost', handleTelnyxClosedLostWebhook);
webhookRouter.post('/instantly-closed-lost', handleInstantlyClosedLostWebhook);
webhookRouter.post('/instantly-noshow', handleInstantlyNoshowWebhook);
webhookRouter.post('/pause-lead', handlePauseLead);
webhookRouter.post('/resume-lead', handleResumeLead);

// Ultravox in-call tools - check availability, book appointment, cancel appointment
webhookRouter.post('/tools/availability', handleCheckAvailability);
webhookRouter.post('/tools/book-appointment', handleBookAppointment);
webhookRouter.post('/tools/cancel-appointment', handleCancelAppointment);
webhookRouter.post('/tools/reschedule-appointment', handleRescheduleAppointment);

// Admin API routes
export const adminRouter = Router();
adminRouter.use(rateLimitMiddleware);
adminRouter.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});
// Everything below this line needs a shared secret.
adminRouter.use(requireApiSecret);
adminRouter.get('/leads', getLeads);
adminRouter.get('/leads/:id', getLeadById);
adminRouter.get('/sequences/sms', getSmsSequences);
adminRouter.put('/sequences/sms/:key', updateSmsSequence);
adminRouter.get('/sequences/email', getEmailSequences);
adminRouter.put('/sequences/email/:key', updateEmailSequence);
adminRouter.get('/cadence', getCadence);
adminRouter.put('/cadence', updateCadence);
adminRouter.get('/logs', getLogs);
adminRouter.get('/analytics/dashboard', getDashboardStats);
adminRouter.get('/analytics/sms', getSmsAnalytics);
adminRouter.get('/analytics/calls', getCallAnalytics);
adminRouter.get('/analytics/instantly', getInstantlyAnalytics);
adminRouter.get('/analytics/email-db', getDbEmailAnalytics);
adminRouter.get('/analytics/mql-outreach', getMqlOutreachAnalytics);
adminRouter.get('/conversations', getConversations);
adminRouter.get('/conversations/:leadId', getLeadConversation);
adminRouter.get('/conversations/:leadId/calls', getLeadCalls);
adminRouter.post('/getcontactmeetingid', getContactMeetingId);
adminRouter.get('/logs/server', getServerLogs);
adminRouter.get('/logs/calls', getCallLogs);
adminRouter.post('/scheduler/run', triggerScheduler);
adminRouter.post('/scheduler/booking-followup', triggerBookingFollowup);
adminRouter.post('/scheduler/chatback-followup', triggerChatbackFollowup);
adminRouter.post('/scheduler/db-cleanup', triggerDbCleanup);
adminRouter.post('/scheduler/noshow-followup', triggerNoshowFollowup);
adminRouter.post('/scheduler/noshow-calls', triggerNoshowCallScheduler);
adminRouter.get('/prompt-templates', getPromptTemplates);
adminRouter.put('/prompt-templates/:type', updatePromptTemplate);
adminRouter.post('/generate-outreach-plan', generateOutreachPlan);
adminRouter.get('/campaign-config', getCampaignConfig);
adminRouter.put('/campaign-config/:leadType', updateCampaignConfig);

// Webhook replay - test/re-trigger call analysis without making a live call
adminRouter.get('/replay-webhook/list', listReplayBodies);
adminRouter.post('/replay-webhook/by-call-id/:callId', replayWebhookByCallId);
adminRouter.post('/replay-webhook', replayWebhookFromBody);

// Cold SMS scheduler + sequence management
adminRouter.post('/scheduler/cold-sms-run', triggerColdSmsScheduler);
adminRouter.post('/scheduler/cold-sms-chatback-followup', triggerColdSmsChatbackFollowup);
adminRouter.get('/cold-sms/sequences', getColdSmsSequencesHandler);
adminRouter.put('/cold-sms/sequences/:key', updateColdSmsSequenceHandler);

// HubSpot find-or-create contact
adminRouter.post('/hubspot/find-or-create', hubspotFindOrCreate);

// Closed Lost outreach system
adminRouter.post('/scheduler/closed-lost-run', triggerClosedLostScheduler);
adminRouter.post('/scheduler/closed-lost-chatback-followup', triggerClosedLostChatbackFollowup);
adminRouter.get('/closed-lost/prompts', getClosedLostPrompts);
adminRouter.put('/closed-lost/prompts/:type', updateClosedLostPrompt);
adminRouter.get('/closed-lost/sequences', getClosedLostGeneratedSequences);
adminRouter.post('/closed-lost/sequences/:leadId/regenerate', regenerateClosedLostSequence);
adminRouter.get('/closed-lost/cadence', getClosedLostCadenceHandler);
adminRouter.put('/closed-lost/cadence', updateClosedLostCadenceHandler);
adminRouter.post('/generate-closed-lost-outreach-plan', generateClosedLostOutreachPlan);
adminRouter.post('/generate-noshow-plan', generateNoshowPlan);

// No-show sequence generation + prompt management
adminRouter.get('/noshow/prompts', getNoshowPrompts);
adminRouter.put('/noshow/prompts/:type', updateNoshowPrompt);
adminRouter.get('/noshow/sequences', getNoshowSequences);
adminRouter.post('/noshow/sequences/:rowId/generate', generateNoshowSequenceForRow);

// Appointment reminder - adds leads to Instantly T-24h before appointment
adminRouter.post('/scheduler/appointment-reminders', triggerAppointmentReminders);

// Appointment SMS reminders - sends SMS 24h and 2h before appointment (one-way, no chatback)
adminRouter.post('/scheduler/appointment-sms-reminders', triggerAppointmentSmsReminders);

// No-show chatback follow-up - 3-step SMS cadence at 24h/48h/72h after outbound noshow chatback reply
adminRouter.post('/scheduler/noshow-chatback-followup', triggerNoshowChatbackFollowup);
adminRouter.post('/hubspot/lookup-by-phone', lookupHubSpotContactByPhone);
adminRouter.post('/lead-lookup', leadLookup);
adminRouter.post('/webrtc/start-call', handleWebRtcStartCall);

// Emergency pause/resume
adminRouter.post('/emergency/pause', handleEmergencyPause);
adminRouter.post('/emergency/resume', handleEmergencyResume);

// Test booking cleanup - cancel Cal.com + HubSpot + DB for a given email
adminRouter.post('/cancel-test-booking', cancelTestBooking);
