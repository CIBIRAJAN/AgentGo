import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2"

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const escapeHtml = (s: string) =>
  String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) throw new Error('Missing Authorization header')

    const { email, password, name, agentCode } = await req.json()

    if (!email || !password || !name || !agentCode) {
      throw new Error('Email, password, name and agentCode are required')
    }

    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
      { auth: { autoRefreshToken: false, persistSession: false } }
    )

    // Verify caller
    const { data: { user: requester }, error: authError } = await supabaseAdmin.auth.getUser(authHeader.replace('Bearer ', ''))
    if (authError || !requester) throw new Error('Unauthorized')

    // Check caller is admin in user_roles (user_metadata is editable by the user, never trust it)
    const { data: roleRow } = await supabaseAdmin
      .from('user_roles')
      .select('role')
      .eq('user_id', requester.id)
      .maybeSingle()
    if (roleRow?.role !== 'admin') {
      return new Response(JSON.stringify({ error: 'Forbidden: Only administrators can create agents' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 403 })
    }

    // 1. Create the Auth User
    const { data: authData, error: createError } = await supabaseAdmin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: name, agent_code: agentCode },
      app_metadata: { role: 'agent' },
    })
    if (createError) throw createError

    // 2. Create / fill the profile (handle_new_user may already have inserted it)
    const { error: profileError } = await supabaseAdmin
      .from('user')
      .upsert([{
        id: authData.user.id,
        name,
        email,
        agent_code: agentCode,
        status: 'active',
        subscription_status: 'none'
      }])
    if (profileError) console.error('Failed to create profile:', profileError)

    // 3. Welcome email. Don't email the password in plain text: send a reset link instead.
    const resendApiKey = Deno.env.get('RESEND_API_KEY')
    if (resendApiKey) {
      const { data: link } = await supabaseAdmin.auth.admin.generateLink({ type: 'recovery', email })
      const actionLink = link?.properties?.action_link
      fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${resendApiKey}` },
        body: JSON.stringify({
          from: 'AgentGo Admin <onboarding@resend.dev>',
          to: email,
          subject: 'Your AgentGo account',
          html: `
            <p>Hello ${escapeHtml(name)},</p>
            <p>Your AgentGo account has been created.</p>
            <p><strong>Email:</strong> ${escapeHtml(email)}<br/>
            <strong>Agent Code:</strong> ${escapeHtml(agentCode)}</p>
            ${actionLink ? `<p><a href="${actionLink}">Set your password</a></p>` : '<p>Use "Forgot password" in the app to set your password.</p>'}
          `
        })
      }).catch(err => console.error('Failed to send email:', err))
    }

    return new Response(
      JSON.stringify({ user: { id: authData.user.id, email: authData.user.email }, message: 'Agent created successfully!' }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200 }
    )

  } catch (error) {
    return new Response(
      JSON.stringify({ error: error.message }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 400 }
    )
  }
})
