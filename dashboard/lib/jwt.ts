import { SignJWT, jwtVerify } from 'jose';

const JWT_SECRET = process.env.JWT_SECRET || 'your-super-secret-jwt-key-change-this-in-production-must-be-at-least-32-characters-long';
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d'; // 7 days default

export interface JWTPayload {
  userId: string;
  email: string;
  fullName: string;
}

// Convert secret to Uint8Array for jose
function getSecretKey(): Uint8Array {
  const encoder = new TextEncoder();
  return encoder.encode(JWT_SECRET);
}

/**
 * Generate a JWT token for a user
 */
export async function generateToken(payload: JWTPayload): Promise<string> {
  const secretKey = getSecretKey();
  
  // Parse expires in (e.g., "7d" = 7 days)
  let expiresInSeconds = 60 * 60 * 24 * 7; // Default 7 days
  if (JWT_EXPIRES_IN.endsWith('d')) {
    const days = parseInt(JWT_EXPIRES_IN.slice(0, -1));
    expiresInSeconds = days * 24 * 60 * 60;
  } else if (JWT_EXPIRES_IN.endsWith('h')) {
    const hours = parseInt(JWT_EXPIRES_IN.slice(0, -1));
    expiresInSeconds = hours * 60 * 60;
  } else if (JWT_EXPIRES_IN.endsWith('m')) {
    const minutes = parseInt(JWT_EXPIRES_IN.slice(0, -1));
    expiresInSeconds = minutes * 60;
  }

  const jwt = await new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + expiresInSeconds)
    .sign(secretKey);

  return jwt;
}

/**
 * Verify and decode a JWT token
 */
export async function verifyToken(token: string): Promise<JWTPayload | null> {
  try {
    const secretKey = getSecretKey();
    const { payload } = await jwtVerify(token, secretKey);
    return payload as JWTPayload;
  } catch (error) {
    return null;
  }
}

/**
 * Generate a secure random token for password reset
 */
export function generateResetToken(): string {
  const crypto = require('crypto');
  return crypto.randomBytes(32).toString('hex');
}

