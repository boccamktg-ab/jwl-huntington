import { isSuperAdminEmail } from '@/lib/admin'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createClient as adminSupabase } from '@supabase/supabase-js'
import { sendEmail, emailSocialWorkerGrantStatusUpdate, emailGrantDecisionAnnouncement } from '@/lib/email'
import { logGrantActivity } from '@/lib/grant-activity'

function db() {
  return adminSupabase(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  )
}

async function requireGrantsReviewer(request: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null

  const isSuperAdmin = isSuperAdminEmail(user.email)

  const { data: member } = await db()
    .from('jwl_members')
    .select('id, status, is_grants_reviewer')
    .eq('auth_id', user.id)
    .maybeSingle()

  const isReviewer = isSuperAdmin || (member?.status === 'approved' && (member?.is_grants_reviewer ?? false))

  if (!isReviewer) return null
  return { user, member }
}

export async function PATCH(request: NextRequest) {
  const auth = await requireGrantsReviewer(request)
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

  const { application_id, action, approved_amount, denial_reason, member_message } = await request.json()

  if (!application_id || !action) {
    return NextResponse.json({ error: 'Missing application_id or action' }, { status: 400 })
  }

  const validActions = ['under_review', 'needs_more_info', 'approve', 'unapprove', 'deny', 'undeny', 'paid_closed']
  if (!validActions.includes(action)) {
    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  }

  const updates: Record<string, any> = {
    reviewer_id: auth.member?.id ?? null,
    updated_at: new Date().toISOString(),
  }

  if (action === 'unapprove') {
    updates.status = 'under_review'
    updates.approved_amount = null
  } else if (action === 'undeny') {
    updates.status = 'under_review'
    updates.denial_reason = null
  } else if (action === 'approve') {
    if (!approved_amount || approved_amount <= 0) {
      return NextResponse.json({ error: 'approved_amount required' }, { status: 400 })
    }
    updates.status = 'approved'
    updates.approved_amount = approved_amount
  } else if (action === 'deny') {
    if (!denial_reason?.trim()) {
      return NextResponse.json({ error: 'denial_reason required' }, { status: 400 })
    }
    updates.status = 'denied'
    updates.denial_reason = denial_reason.trim()
  } else if (action === 'paid_closed') {
    updates.status = 'paid_closed'
    updates.closed_at = new Date().toISOString()
  } else {
    updates.status = action
  }

  const { error } = await db()
    .from('grant_applications')
    .update(updates)
    .eq('id', application_id)

  if (error) {
    console.error(error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  const actionLabels: Record<string, string> = {
    under_review: 'Marked under review',
    needs_more_info: 'Requested more info',
    approve: 'Approved',
    unapprove: 'Unapproved',
    deny: 'Denied',
    undeny: 'Reversed denial',
    paid_closed: 'Marked paid / closed',
  }
  const detailParts: string[] = []
  if (action === 'approve') detailParts.push(`$${approved_amount}`)
  if (action === 'deny') detailParts.push(denial_reason.trim())
  if (member_message?.trim() && ['approve', 'deny'].includes(action)) detailParts.push('announcement sent to members')
  await logGrantActivity({
    applicationId: application_id,
    actor: auth.user,
    action: actionLabels[action],
    detail: detailParts.join(' · ') || null,
  })

  // Notify social worker of meaningful status changes
  const notifyStatuses = ['approved', 'denied', 'needs_more_info', 'paid_closed']
  if (notifyStatuses.includes(updates.status)) {
    const { data: grantApp } = await db()
      .from('grant_applications')
      .select('referrer_id')
      .eq('id', application_id)
      .maybeSingle()
    if (grantApp) {
      const { data: sw } = await db()
        .from('social_workers')
        .select('name, email')
        .eq('id', grantApp.referrer_id)
        .maybeSingle()
      if (sw?.email) {
        const { subject, html } = emailSocialWorkerGrantStatusUpdate(
          sw.name,
          application_id,
          updates.status,
          updates.approved_amount,
          updates.denial_reason,
        )
        await sendEmail({ to: sw.email, subject, html })
      }
    }
  }

  // Optional member announcement on approve/deny
  if (member_message?.trim() && ['approve', 'deny'].includes(action)) {
    const decision = action === 'approve' ? 'approved' : 'denied'
    const { data: members } = await db()
      .from('jwl_members')
      .select('name, email')
      .eq('status', 'approved')
      .not('email', 'is', null)

    for (const m of members ?? []) {
      if (!m.email) continue
      const { subject, html } = emailGrantDecisionAnnouncement(m.name, decision, member_message.trim())
      await sendEmail({ to: m.email, subject, html })
    }
  }

  return NextResponse.json({ ok: true })
}
