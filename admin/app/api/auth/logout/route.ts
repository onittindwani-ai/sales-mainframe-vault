import { NextResponse } from "next/server";
import { headers } from "next/headers";

export async function POST() {
  const headersList = headers();
  const host = headersList.get("host") ?? "localhost:3000";
  const proto = headersList.get("x-forwarded-proto") ?? "http";
  const response = NextResponse.redirect(
    new URL("/admin/login", `${proto}://${host}`)
  );
  response.cookies.set("mql_admin_token", "", {
    httpOnly: true,
    maxAge: 0,
    path: "/",
  });
  return response;
}
