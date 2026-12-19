import { createClient } from '@supabase/supabase-js'

function db() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  )
}

type Actor = { id: string; email?: string | null }

export async function logGrantActivity(params: {
  applicationId: string
  actor: Actor
  action: string
  detail?: string | null
}) {
  try {
    const supabase = db()
    let name: string | null = null
    let role = 'JWL admin'

    const { data: member } = await supabase
      .from('jwl_members').select('name').eq('auth_id', params.actor.id).maybeSingle()
    if (member?.name) {
      name = member.name
      role = 'JWL'
    } else {
      const { data: sw } = await supabase
        .from('social_workers').select('name').eq('auth_id', params.actor.id).maybeSingle()
      if (sw?.name) {
        name = sw.name
        role = 'Referrer'
      }
    }

    if (!name) {
      let email = params.actor.email
      if (!email) {
        const { data } = await supabase.auth.admin.getUserById(params.actor.id)
        email = data?.user?.email
      }
      name = email ?? 'Unknown user'
    }

    await supabase.from('grant_activity').insert({
      application_id: params.applicationId,
      actor_auth_id: params.actor.id,
      actor_name: name,
      actor_role: role,
      action: params.action,
      detail: params.detail?.slice(0, 500) ?? null,
    })
  } catch (err) {
    console.error('Failed to log grant activity', err)
  }
}
