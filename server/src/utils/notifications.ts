import axios from 'axios';
import { logger } from './logger';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export async function notifyOwnerAppointmentBooked(
  leadName: string | null,
  leadEmail: string | null,
  leadPhone: string | null,
  companyName: string | null,
  appointmentTime: string,
  channel: 'sms' | 'email',
): Promise<void> {
  const webhookUrl = process.env.ERROR_WEBHOOK_URL;
  if (!webhookUrl) return;
  try {
    await axios.post(
      webhookUrl,
      {
        type: 'AppointmentBooked',
        channel,
        leadName,
        leadEmail,
        leadPhone,
        companyName,
        appointmentTime,
      },
      { timeout: 8000 },
    );
  } catch (err: unknown) {
    logger.error('notifyOwnerAppointmentBooked failed', {
      error: getErrorMessage(err),
    });
  }
}

export async function notifyAppointmentBookingFailed(
  leadName: string | null,
  leadEmail: string | null,
  leadPhone: string | null,
  companyName: string | null,
  appointmentTime: string,
  channel: 'sms' | 'email' | 'call',
  errorDetails: string,
): Promise<void> {
  const webhookUrl = process.env.ERROR_WEBHOOK_URL;
  if (!webhookUrl) return;
  try {
    await axios.post(
      webhookUrl,
      {
        type: 'AppointmentBookingFailed',
        channel,
        leadName,
        leadEmail,
        leadPhone,
        companyName,
        appointmentTime,
        errorDetails,
      },
      { timeout: 8000 },
    );
  } catch (err: unknown) {
    logger.error('notifyAppointmentBookingFailed failed', {
      error: getErrorMessage(err),
    });
  }
}

export async function notifyOwnerEscalation(
  channel: 'sms' | 'email',
  leadName: string | null,
  leadEmail: string | null,
  leadPhone: string | null,
  companyName: string | null,
  inboundMessage: string,
  aiAnalysis?: string,
): Promise<void> {
  const webhookUrl = process.env.ERROR_WEBHOOK_URL;
  if (!webhookUrl) return;
  try {
    await axios.post(
      webhookUrl,
      {
        type: 'EscalationRequired',
        channel,
        leadName,
        leadEmail,
        leadPhone,
        companyName,
        inboundMessage,
        aiAnalysis,
      },
      { timeout: 8000 },
    );
  } catch (err: unknown) {
    logger.error('notifyOwnerEscalation failed', { error: getErrorMessage(err) });
  }
}
