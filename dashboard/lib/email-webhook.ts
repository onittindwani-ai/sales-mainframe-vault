/**
 * Send email via webhook to n8n
 */
export async function sendEmailViaWebhook(data: {
  to: string;
  subject: string;
  text: string;
  html: string;
  from?: string;
}): Promise<boolean> {
  const webhookUrl = 'https://{AUTOMATION_HOST}/webhook/outbound-send-support-mail';
  
  const emailData = {
    to: data.to,
    subject: data.subject,
    text: data.text,
    html: data.html,
    from: data.from || 'person@example.com',
  };

  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(emailData),
    });

    return response.ok;
  } catch (error) {
    console.error('Error sending email via webhook:', error);
    return false;
  }
}

/**
 * Generate email verification email HTML
 */
export function generateEmailVerificationHTML(verificationLink: string): string {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Email Verification</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <div style="background-color: #ffffff; border: 1px solid #e5e7eb; border-radius: 8px; padding: 30px;">
    <h1 style="color: #111827; font-size: 24px; font-weight: 600; margin-top: 0; margin-bottom: 20px;">Verify Your Email Address</h1>
    
    <p style="color: #374151; font-size: 16px; margin-bottom: 20px;">
      Hello,
    </p>
    
    <p style="color: #374151; font-size: 16px; margin-bottom: 20px;">
      Thank you for signing up for {PRODUCT}! Please verify your email address to complete your registration.
    </p>
    
    <div style="text-align: center; margin: 30px 0;">
      <a href="${verificationLink}" 
         style="display: inline-block; background-color: #111827; color: #ffffff; text-decoration: none; padding: 12px 24px; border-radius: 6px; font-weight: 500; font-size: 16px;">
        Verify Email Address
      </a>
    </div>
    
    <p style="color: #6b7280; font-size: 14px; margin-bottom: 10px;">
      Or copy and paste this link into your browser:
    </p>
    <p style="color: #6b7280; font-size: 14px; word-break: break-all; margin-bottom: 20px;">
      ${verificationLink}
    </p>
    
    <p style="color: #6b7280; font-size: 14px; margin-bottom: 20px;">
      This link will expire in 24 hours.
    </p>
    
    <p style="color: #6b7280; font-size: 14px; margin-bottom: 0;">
      If you did not create an account, please ignore this email.
    </p>
    
    <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 30px 0;">
    
    <p style="color: #9ca3af; font-size: 12px; margin-bottom: 0;">
      Best regards,<br>
      {PRODUCT} Team
    </p>
  </div>
</body>
</html>`;
}

/**
 * Generate password reset email HTML
 */
export function generatePasswordResetEmailHTML(resetLink: string): string {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Password Reset</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <div style="background-color: #ffffff; border: 1px solid #e5e7eb; border-radius: 8px; padding: 30px;">
    <h1 style="color: #111827; font-size: 24px; font-weight: 600; margin-top: 0; margin-bottom: 20px;">Password Reset Request</h1>
    
    <p style="color: #374151; font-size: 16px; margin-bottom: 20px;">
      Hello,
    </p>
    
    <p style="color: #374151; font-size: 16px; margin-bottom: 20px;">
      You requested to reset your password for your {PRODUCT} account.
    </p>
    
    <div style="text-align: center; margin: 30px 0;">
      <a href="${resetLink}" 
         style="display: inline-block; background-color: #111827; color: #ffffff; text-decoration: none; padding: 12px 24px; border-radius: 6px; font-weight: 500; font-size: 16px;">
        Reset Password
      </a>
    </div>
    
    <p style="color: #6b7280; font-size: 14px; margin-bottom: 10px;">
      Or copy and paste this link into your browser:
    </p>
    <p style="color: #6b7280; font-size: 14px; word-break: break-all; margin-bottom: 20px;">
      ${resetLink}
    </p>
    
    <p style="color: #6b7280; font-size: 14px; margin-bottom: 20px;">
      This link will expire in 1 hour.
    </p>
    
    <p style="color: #6b7280; font-size: 14px; margin-bottom: 0;">
      If you did not request this password reset, please ignore this email.
    </p>
    
    <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 30px 0;">
    
    <p style="color: #9ca3af; font-size: 12px; margin-bottom: 0;">
      Best regards,<br>
      {PRODUCT} Team
    </p>
  </div>
</body>
</html>`;
}

