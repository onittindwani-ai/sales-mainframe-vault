"use server"

// Placeholder: the original actions file was not in the saved code, so every action reports "not configured".

export type ActionResult = {
  success: boolean
  message: string
  error: string
}

function notConfigured(): ActionResult {
  return { success: false, message: "Not configured", error: "Not configured" }
}

export async function createLeadsFromCSV(_leadListId: unknown, _rows: unknown[]): Promise<ActionResult> {
  return notConfigured()
}
