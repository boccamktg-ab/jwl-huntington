import { NextRequest, NextResponse } from 'next/server'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { sendEmail, getGrantsReviewerEmails, emailAdminNewGrant } from '@/lib/email'
import { logGrantActivity } from '@/lib/grant-activity'

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { data: sw } = await supabase
      .from('social_workers')
      .select('id, name, status')
      .eq('auth_id', user.id)
      .single()

    if (!sw || sw.status !== 'approved') {
      return NextResponse.json({ error: 'Account not approved' }, { status: 403 })
    }

    const body = await req.json()
    const { grant_type, status, requested_amount, details, household_members } = body

    if (!['charitable_children', 'lift_fund'].includes(grant_type)) {
      return NextResponse.json({ error: 'Invalid grant type' }, { status: 400 })
    }

    const service = await createServiceClient()

    const { data: app, error: appError } = await service
      .from('grant_applications')
      .insert({
        grant_type,
        status,
        requested_amount,
        referrer_id: sw.id,
        submitted_at: status === 'submitted' ? new Date().toISOString() : null,
      })
      .select('id')
      .single()

    if (appError || !app) {
      console.error(appError)
      return NextResponse.json({ error: 'Failed to create application' }, { status: 500 })
    }

    const { error: detailError } = await service
      .from('grant_application_details')
      .insert({ application_id: app.id, ...details })

    if (detailError) {
      console.error(detailError)
      await service.from('grant_applications').delete().eq('id', app.id)
      return NextResponse.json({ error: 'Failed to save application details' }, { status: 500 })
    }

    // Save household members for Lift Fund
    if (grant_type === 'lift_fund' && Array.isArray(household_members) && household_members.length > 0) {
      const rows = household_members
        .filter((m: any) => m.full_name?.trim())
        .map((m: any, i: number) => ({
          application_id: app.id,
          full_name: m.full_name.trim(),
          age: m.age || null,
          married: m.married ?? false,
          sort_order: i,
        }))
      if (rows.length > 0) {
        await service.from('grant_household_members').insert(rows)
      }
    }

    await logGrantActivity({
      applicationId: app.id,
      actor: user,
      action: status === 'submitted' ? 'Submitted application' : 'Saved draft application',
    })

    if (status === 'submitted') {
      const reviewerEmails = await getGrantsReviewerEmails()
      if (reviewerEmails.length > 0) {
        const { subject, html } = emailAdminNewGrant(
          sw.name ?? 'Unknown',
          user.email ?? '',
          grant_type,
          requested_amount,
        )
        await sendEmail({ to: reviewerEmails, subject, html })
      }
    }

    return NextResponse.json({ id: app.id })
  } catch (err) {
    console.error(err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
