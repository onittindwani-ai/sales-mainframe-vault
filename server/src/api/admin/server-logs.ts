import { Request, Response } from 'express';
import { readFileSync, existsSync } from 'fs';
import { logger } from '../../utils/logger';

const OUT_LOG   = process.env.PM2_OUT_LOG ?? '/var/log/pm2/mql-out.log';
const ERR_LOG   = process.env.PM2_ERR_LOG ?? '/var/log/pm2/mql-error.log';

// Strip ANSI escape codes
const ANSI_RE = /\x1B\[[0-9;]*m/g;
function stripAnsi(s: string): string { return s.replace(ANSI_RE, ''); }

// Parse a PM2 log line: "0|app | YYYY-MM-DD HH:mm:ss: info: msg {json}"
interface ParsedLine {
  timestamp: string;
  level: string;
  message: string;
  source: 'out' | 'error';
}

function parseLine(raw: string, source: 'out' | 'error'): ParsedLine | null {
  const clean  = stripAnsi(raw).trim();
  if (!clean) return null;

  // Format A (plain): "YYYY-MM-DD HH:mm:ss: info: message"
  const mA = clean.match(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}):\s+(info|warn|error|debug)?:?\s*(.*)/s);
  if (mA) {
    return {
      timestamp: mA[1] ?? '',
      level:     mA[2] ?? (source === 'error' ? 'error' : 'info'),
      message:   (mA[3] ?? '').trim(),
      source,
    };
  }

  // Format B (prefixed): "0|app | YYYY-MM-DD HH:mm:ss: info: message"
  const mB = clean.match(/^\d+\|[\w-]+\s+\|\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}):\s+(info|warn|error|debug)?:?\s*(.*)/s);
  if (mB) {
    return {
      timestamp: mB[1] ?? '',
      level:     mB[2] ?? (source === 'error' ? 'error' : 'info'),
      message:   (mB[3] ?? '').trim(),
      source,
    };
  }

  // Fallback: return raw line with no timestamp
  return { timestamp: '', level: source === 'error' ? 'error' : 'info', message: clean, source };
}

function tailFile(filePath: string, maxLines: number, source: 'out' | 'error'): ParsedLine[] {
  if (!existsSync(filePath)) return [];
  try {
    const content = readFileSync(filePath, 'utf-8');
    return content
      .split('\n')
      .filter(Boolean)
      .slice(-maxLines * 2)          // over-fetch then filter
      .map(l => parseLine(l, source))
      .filter((l): l is ParsedLine => l !== null)
      .slice(-maxLines);
  } catch {
    return [];
  }
}

function getErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export async function getServerLogs(req: Request, res: Response): Promise<void> {
  try {
    const lines  = Math.min(parseInt(String(req.query['lines'] ?? '300'), 10), 1000);
    const type   = String(req.query['type'] ?? 'all'); // all | out | error
    const search = typeof req.query['search'] === 'string' ? req.query['search'].toLowerCase() : '';

    const out  = type !== 'error' ? tailFile(OUT_LOG,  lines, 'out')   : [];
    const err  = type !== 'out'   ? tailFile(ERR_LOG,  lines, 'error') : [];

    // Sort newest-first: timestamps are "YYYY-MM-DD HH:mm:ss" - string compare works
  let merged = [...out, ...err]
    .sort((a, b) => {
      if (!a.timestamp && !b.timestamp) return 0;
      if (!a.timestamp) return 1;   // no timestamp → push to bottom
      if (!b.timestamp) return -1;
      return b.timestamp > a.timestamp ? 1 : b.timestamp < a.timestamp ? -1 : 0;
    })
    .slice(0, lines);

    if (search) {
      merged = merged.filter(l => l.message.toLowerCase().includes(search));
    }

    res.json({ success: true, data: merged, total: merged.length });
  } catch (e: unknown) {
    logger.error('getServerLogs failed', { error: getErrorMessage(e) });
    res.status(500).json({ success: false, error: getErrorMessage(e) });
  }
}
