import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { requireGrantsReviewerFromRequest } from '@/lib/admin'
import { sendEmail, emailGrantMemberVote } from '@/lib/email'
import { logGrantActivity } from '@/lib/grant-activity'

const BASE = 'https://portal.jwlhuntington.org'

function db() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  )
}

// GET — fetch tally for an application
export async function GET(request: NextRequest) {
  if (!await requireGrantsReviewerFromRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
  }

  const applicationId = request.nextUrl.searchParams.get('application_id')
  if (!applicationId) return NextResponse.json({ error: 'Missing application_id' }, { status: 400 })

  const supabase = db()

  const { data: votes } = await supabase
    .from('grant_member_votes')
    .select('vote, notes, voted_at, jwl_members(name)')
    .eq('application_id', applicationId)
    .order('voted_at', { ascending: true })

  const tally = { yes: 0, no: 0, more_info: 0, pending: 0 }
  const details: { name: string; vote: string | null; notes: string | null; voted_at: string | null }[] = []

  for (const v of votes ?? []) {
    const member = (v as any).jwl_members
    if (v.vote === 'yes') tally.yes++
    else if (v.vote === 'no') tally.no++
    else if (v.vote === 'more_info') tally.more_info++
    else tally.pending++
    details.push({ name: member?.name ?? '—', vote: v.vote, notes: v.notes, voted_at: v.voted_at })
  }

  return NextResponse.json({ tally, details })
}

// PATCH — close, pause, or resume a vote
export async function PATCH(request: NextRequest) {
  const actor = await requireGrantsReviewerFromRequest(request)
  if (!actor) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
  }

  const { application_id, action, vote_summary } = await request.json()
  if (!application_id || !['close', 'resume', 'resend'].includes(action)) {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }

  const supabase = db()

  // Resend: update summary and re-email all members (voting stays open)
  if (action === 'resend') {
    if (!vote_summary?.trim()) {
      return NextResponse.json({ error: 'vote_summary is required' }, { status: 400 })
    }

    await supabase
      .from('grant_applications')
      .update({ vote_summary: vote_summary.trim() })
      .eq('id', application_id)

    const { data: votes } = await supabase
      .from('grant_member_votes')
      .select('token, member_id, jwl_members(name, email)')
      .eq('application_id', application_id)

    let sent = 0
    for (const v of votes ?? []) {
      const member = (v as any).jwl_members
      if (!member?.email) continue
      const payload = emailGrantMemberVote(
        member.name,
        vote_summary.trim(),
        `${BASE}/api/grants/vote/${v.token}?v=yes`,
        `${BASE}/api/grants/vote/${v.token}?v=no`,
        `${BASE}/vote/${v.token}`,
      )
      await sendEmail({ to: member.email, subject: payload.subject, html: payload.html })
      sent++
    }
    await logGrantActivity({
      applicationId: application_id,
      actor,
      action: 'Updated vote message and resent to members',
      detail: `emailed ${sent} member${sent === 1 ? '' : 's'}`,
    })
    return NextResponse.json({ ok: true, sent })
  }

  const newStatus = action === 'close' ? 'closed' : 'open'

  await supabase
    .from('grant_applications')
    .update({ vote_status: newStatus })
    .eq('id', application_id)

  await logGrantActivity({
    applicationId: application_id,
    actor,
    action: action === 'close' ? 'Closed member vote' : 'Resumed member vote',
  })

  if (action === 'resume') {
    // No emails — use "Update & Resend" to notify members of new information
    return NextResponse.json({ ok: true })
  }

  return NextResponse.json({ ok: true })
}
