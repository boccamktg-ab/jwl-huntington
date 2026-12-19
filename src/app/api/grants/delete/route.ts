import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { requireAdminFromRequest } from '@/lib/admin'
import { logGrantActivity } from '@/lib/grant-activity'

function db() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  )
}

export async function DELETE(request: NextRequest) {
  const actor = await requireAdminFromRequest(request)
  if (!actor) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
  }

  const { applicationId } = await request.json()
  if (!applicationId) return NextResponse.json({ error: 'Missing applicationId' }, { status: 400 })

  const { error } = await db().from('grant_applications').delete().eq('id', applicationId)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  await logGrantActivity({ applicationId, actor, action: 'Deleted application' })

  return NextResponse.json({ ok: true })
}
