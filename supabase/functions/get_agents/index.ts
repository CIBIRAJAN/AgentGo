import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2"

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) throw new Error('Missing Authorization header')

    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
      { auth: { autoRefreshToken: false, persistSession: false } }
    )

    // 1. Verify requester
    const token = authHeader.replace('Bearer ', '')
    const { data: { user: requester }, error: authError } = await supabaseAdmin.auth.getUser(token)
    if (authError || !requester) throw new Error('Unauthorized')

    // 2. Check requester role in user_roles (user_metadata is editable by the user, never trust it)
    const { data: roleRow } = await supabaseAdmin
      .from('user_roles')
      .select('role')
      .eq('user_id', requester.id)
      .maybeSingle()
    if (roleRow?.role !== 'admin') {
      console.error(`Rejected access to non-admin user: ${requester.id}`)
      return new Response(JSON.stringify({ error: 'Forbidden: Only administrators can list agents' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 403 })
    }

    // 3. List all users from Auth (Service Role)
    const { data: { users: authUsers }, error: listError } = await supabaseAdmin.auth.admin.listUsers()
    if (listError) throw listError

    // 4. List all profiles from public.user (Bypass RLS)
    const { data: profiles, error: profileError } = await supabaseAdmin
      .from('user')
      .select('*')
    if (profileError) throw profileError

    const { data: roles } = await supabaseAdmin.from('user_roles').select('user_id, role')
    const roleMap = Object.fromEntries(roles?.map(r => [r.user_id, r.role]) ?? [])

    // 5. Create profile map
    const profileMap = Object.fromEntries(profiles?.map(p => [p.id, p]) ?? [])

    // 6. Merge data
    const mergedUsers = authUsers.map(u => {
      const profile = profileMap[u.id]
      return {
        id: u.id,
        email: u.email,
        created_at: u.created_at,
        // role comes from user_roles so the admin UI shows the real role
        user_metadata: { ...u.user_metadata, role: roleMap[u.id] ?? 'agent' },
        agent_code: profile?.agent_code || u.user_metadata?.agent_code || 'N/A',
        status: profile?.status || 'active',
        subscription_status: profile?.subscription_status || 'none'
      }
    })

    return new Response(
      JSON.stringify({ users: mergedUsers }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200 }
    )

  } catch (error) {
    console.error('get_agents error:', error.message)
    return new Response(
      JSON.stringify({ error: error.message }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 400 }
    )
  }
})
