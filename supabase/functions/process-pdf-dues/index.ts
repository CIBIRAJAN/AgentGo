import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

async function fetchWithTimeout(url: string, options: any = {}, timeoutMs = 45000) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal
    });
    clearTimeout(id);
    return response;
  } catch (error) {
    clearTimeout(id);
    throw error;
  }
}

Deno.serve(async (req: Request) => {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  // Add a helper GET request to list Gemini models for debugging
  if (req.method === 'GET') {
    try {
      const geminiApiKey = Deno.env.get('GEMINI_API_KEY');
      if (!geminiApiKey) {
        return new Response(JSON.stringify({ error: 'GEMINI_API_KEY is not set' }), {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${geminiApiKey}`);
      const data = await res.json();
      return new Response(JSON.stringify(data, null, 2), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    } catch (e: any) {
      return new Response(JSON.stringify({ error: e.message }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
  }

  let pdf_upload_id: string | undefined;

  try {
    // Get auth token from request
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: 'Missing authorization header' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Create Supabase client with user's auth token
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!; // Use service role key to download files and run admin RPCs
    const supabase = createClient(supabaseUrl, supabaseKey);

    // Get the authenticated user from auth token
    const userClient = createClient(supabaseUrl, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user }, error: authError } = await userClient.auth.getUser();
    if (authError || !user) {
      return new Response(
        JSON.stringify({ error: 'Unauthorized' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const body = await req.json();
    const { target_user_id, pdf_pages } = body;
    pdf_upload_id = body.pdf_upload_id;
    const ownerId = target_user_id || user.id;

    if (!pdf_upload_id) {
      return new Response(
        JSON.stringify({ error: 'Missing required field: pdf_upload_id' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // 1. Fetch the PDF upload metadata
    const { data: upload, error: uploadError } = await supabase
      .from('pdf_uploads')
      .select('*')
      .eq('id', pdf_upload_id)
      .eq('user_id', ownerId)
      .single();

    if (uploadError || !upload) {
      return new Response(
        JSON.stringify({ error: 'Upload record not found', details: uploadError?.message }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Update status to processing
    await supabase
      .from('pdf_uploads')
      .update({ status: 'processing', error_message: null })
      .eq('id', pdf_upload_id);

    let pdfPages: string[] = [];

    if (pdf_pages && Array.isArray(pdf_pages) && pdf_pages.length > 0) {
      console.log(`Received ${pdf_pages.length} pre-extracted PDF pages from client. Bypassing heavy Deno PDF parsing to save memory!`);
      pdfPages = pdf_pages;
    } else {
      console.log("No pre-extracted pages received. Downloading PDF and parsing with unpdf inside Deno...");
      // 2. Download the PDF file from Supabase Storage (bucket is 'due-pdfs')
      const storagePath = `${ownerId}/${upload.file_name}`;
      const { data: pdfBlob, error: downloadError } = await supabase.storage
        .from('due-pdfs')
        .download(storagePath);

      if (downloadError || !pdfBlob) {
        console.error('Download error:', downloadError);
        await supabase
          .from('pdf_uploads')
          .update({ status: 'failed', error_message: 'Failed to download PDF from storage' })
          .eq('id', pdf_upload_id);

        return new Response(
          JSON.stringify({ error: 'Failed to download PDF file', details: downloadError?.message }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      // Convert Blob to ArrayBuffer
      const arrayBuffer = await pdfBlob.arrayBuffer();

      // 3. Extract text from PDF page by page
      try {
        const { getDocumentProxy, extractText } = await import("npm:unpdf");
        const pdfData = await getDocumentProxy(new Uint8Array(arrayBuffer));
        const extracted = await extractText(pdfData, { mergePages: false });

        if (Array.isArray(extracted.text)) {
          pdfPages = extracted.text;
        } else if (typeof extracted.text === 'string') {
          pdfPages = [extracted.text];
        } else {
          pdfPages = [];
        }
      } catch (parseErr: any) {
        console.error('PDF parsing error:', parseErr);
        await supabase
          .from('pdf_uploads')
          .update({ status: 'failed', error_message: `PDF text extraction failed: ${parseErr.message}` })
          .eq('id', pdf_upload_id);

        return new Response(
          JSON.stringify({ error: 'Failed to extract text from PDF file', details: parseErr.message }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    }

    if (pdfPages.length === 0) {
      await supabase
        .from('pdf_uploads')
        .update({ status: 'failed', error_message: 'Extracted PDF pages are empty' })
        .eq('id', pdf_upload_id);

      return new Response(
        JSON.stringify({ error: 'Extracted PDF text is empty. The PDF might contain images or be unreadable.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // 4. Send chunks to AI (Gemini flash free tier, or OpenAI GPT-4o)
    const geminiApiKey = Deno.env.get('GEMINI_API_KEY');
    const openaiApiKey = Deno.env.get('OPENAI_API_KEY');

    console.log("Environment variables diagnostic:");
    console.log("- GEMINI_API_KEY present:", !!geminiApiKey);
    console.log("- OPENAI_API_KEY present:", !!openaiApiKey);

    if (!geminiApiKey && !openaiApiKey) {
      const errMsg = 'Neither GEMINI_API_KEY nor OPENAI_API_KEY secret is set in Supabase. Please set at least one in the Supabase Dashboard.';
      await supabase
        .from('pdf_uploads')
        .update({ status: 'failed', error_message: errMsg })
        .eq('id', pdf_upload_id);

      return new Response(
        JSON.stringify({ error: errMsg }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const dueMonth = upload.due_month || body.due_month || "";

    // Chunk pages: group every 2 pages together (normally 30-40 records per chunk)
    const chunks: string[] = [];
    const pagesPerChunk = 2;
    for (let i = 0; i < pdfPages.length; i += pagesPerChunk) {
      const chunkText = pdfPages.slice(i, i + pagesPerChunk).join("\n--- PAGE BREAK ---\n");
      if (chunkText.trim()) {
        chunks.push(chunkText.trim());
      }
    }

    // Budget-aware extraction. We must finish inside Supabase's 150s worker wall-clock
    // limit AND survive Gemini free-tier 503 "overloaded" responses. We prefer the
    // genuinely-fast gemini-2.0-flash (no hidden "thinking" latency) and fall back to
    // gemini-flash-latest only if a model is unavailable (404).
    const startTime = Date.now();
    const DEADLINE_MS = 135000; // hard stop with margin under the 150s kill limit
    const GEMINI_MODELS = ["gemini-2.0-flash", "gemini-flash-latest"];

    // Extract one chunk via AI. Returns parsed { dues, agent_name, agent_code, branch_code }.
    // Throws on unrecoverable failure.
    async function extractChunk(chunkText: string, c: number): Promise<any> {
      const aiPrompt = `You are a professional LIC premium due list data extraction system.
Your task is to parse a chunk of a LIC Premium Due List and extract EVERY single row of client policy due records.

Here is the RAW text from this chunk of the PDF:
====================
${chunkText}
====================

CRITICAL EXTRACTION RULES:
1. Extract ALL valid policy due records. Do NOT skip any record under any circumstances!
2. Maintain the EXACT order of rows as they appear in the PDF text from top to bottom.
3. Keep exact client names and policy numbers (policy numbers must be 9 digits).
4. For each row, map the columns exactly.
5. S.No (serial_number) MUST be extracted exactly as it appears in the PDF or generated sequentially starting from 1 matching the exact row order.
6. The fields you must extract for each record are:
   - serial_number (integer): the row's serial number (e.g. 1, 2, 3...)
   - policy_number (string): the 9-digit policy number
   - customer_name (string): exact name of the assured
   - doc (string): Date of Commencement (e.g. DD/MM/YYYY)
   - plan_term (string): Pln/Tm (e.g. "914/20" or similar)
   - mode (string): Mode of payment (Hly, Qly, Mly, Yly, SSS, etc.)
   - fup (string): First Unpaid Premium date (e.g. MM/YYYY or DD/MM/YYYY)
   - fig (string): FY or ST or similar status indicator if present (otherwise empty)
   - premium_amount (number): the Premium amount (InstPrem)
   - gst_amount (number): the GST amount
   - total_premium (number): the Total Premium amount (TotPrem)
   - commission_amount (number): the Commission/Due amount (often listed as "Due" or "Comm" in table)
   - est_commission (number): the Estimated Commission if listed (otherwise calculated/0)

Ensure the extracted total_premium is premium_amount + gst_amount.
Return ONLY a valid JSON object matching this structure:
{
  "agent_name": "extracted agent name if found on this page, else empty",
  "agent_code": "extracted agent code if found on this page, else empty",
  "branch_code": "extracted branch code if found on this page, else empty",
  "dues": [
    {
      "serial_number": 1,
      "policy_number": "123456789",
      "customer_name": "CLIENT NAME",
      "doc": "15/06/2018",
      "plan_term": "914/20",
      "mode": "Yly",
      "fup": "06/2026",
      "fig": "FY",
      "premium_amount": 10500.00,
      "gst_amount": 472.50,
      "total_premium": 10972.50,
      "commission_amount": 525.00,
      "est_commission": 525.00
    }
  ]
}`;

      if (openaiApiKey) {
        console.log(`Using OpenAI GPT-4o for chunk ${c + 1}...`);
        const openaiResponse = await fetchWithTimeout(
          "https://api.openai.com/v1/chat/completions",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Authorization": `Bearer ${openaiApiKey}`,
            },
            body: JSON.stringify({
              model: "gpt-4o",
              temperature: 0.1,
              response_format: { type: "json_object" },
              messages: [
                {
                  role: "system",
                  content: "You are a highly precise LIC premium data extraction AI that only outputs valid JSON.",
                },
                { role: "user", content: aiPrompt },
              ],
            }),
          },
          60000
        );

        if (!openaiResponse.ok) {
          const errText = await openaiResponse.text();
          throw new Error(`OpenAI failed on chunk ${c + 1}: ${errText}`);
        }

        const aiResultJson = await openaiResponse.json();
        return JSON.parse(aiResultJson.choices[0].message.content);
      }

      // Gemini path: budget-aware retries that ride out 503/429 overload with
      // exponential backoff, and switch model on 404 (model unavailable).
      const maxAttempts = 6;
      let lastErrText = "";
      let modelIdx = 0;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const elapsed = Date.now() - startTime;
        if (elapsed > DEADLINE_MS) {
          throw new Error(`Time budget exhausted before chunk ${c + 1} succeeded (last: ${lastErrText})`);
        }
        const model = GEMINI_MODELS[Math.min(modelIdx, GEMINI_MODELS.length - 1)];
        // gemini-flash-latest is a 2.5 "thinking" model — disable thinking so it stays
        // fast. gemini-2.0-flash does NOT accept thinkingConfig, so only send it for 2.5/latest.
        const isThinkingModel = model.includes("2.5") || model.includes("latest");
        const generationConfig: any = {
          responseMimeType: "application/json",
          temperature: 0.1,
          maxOutputTokens: 8192,
        };
        if (isThinkingModel) generationConfig.thinkingConfig = { thinkingBudget: 0 };

        console.log(`Chunk ${c + 1}: ${model} attempt ${attempt}/${maxAttempts} (elapsed ${Math.round(elapsed / 1000)}s)...`);
        try {
          const geminiResponse = await fetchWithTimeout(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiApiKey}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                contents: [{ parts: [{ text: aiPrompt }] }],
                generationConfig,
              }),
            },
            40000
          );

          if (!geminiResponse.ok) {
            const errText = await geminiResponse.text();
            lastErrText = `status ${geminiResponse.status} on ${model}: ${errText}`;

            // Model not found / unsupported arg -> try the fallback model immediately.
            if ((geminiResponse.status === 404 || geminiResponse.status === 400) &&
                modelIdx < GEMINI_MODELS.length - 1) {
              modelIdx++;
              continue;
            }

            const isRetryable = geminiResponse.status === 503 ||
                geminiResponse.status === 429 || geminiResponse.status >= 500;
            if (isRetryable && attempt < maxAttempts) {
              const wait = Math.min(2000 * Math.pow(2, attempt - 1), 15000);
              if (Date.now() - startTime + wait > DEADLINE_MS) {
                throw new Error(`No time left to retry chunk ${c + 1}: ${lastErrText}`);
              }
              console.log(`Gemini overloaded on chunk ${c + 1}; backing off ${wait / 1000}s...`);
              await new Promise((resolve) => setTimeout(resolve, wait));
              continue;
            }
            throw new Error(`Gemini failed on chunk ${c + 1} (${lastErrText})`);
          }

          const geminiResultJson = await geminiResponse.json();
          const rawText = geminiResultJson.candidates?.[0]?.content?.parts?.[0]?.text;
          if (!rawText) {
            throw new Error(`Gemini returned an empty response on chunk ${c + 1} (${model})`);
          }
          return JSON.parse(rawText.trim());
        } catch (err: any) {
          lastErrText = err.message || String(err);
          console.warn(`Gemini attempt ${attempt} failed for chunk ${c + 1}: ${lastErrText}`);
          if (attempt < maxAttempts) {
            const wait = Math.min(2000 * Math.pow(2, attempt - 1), 15000);
            if (Date.now() - startTime + wait > DEADLINE_MS) break;
            await new Promise((resolve) => setTimeout(resolve, wait));
          }
        }
      }
      throw new Error(`Gemini exception on chunk ${c + 1} after ${maxAttempts} attempts: ${lastErrText}`);
    }

    // Process chunks through a bounded concurrency pool. Results are kept in chunk
    // order so the PDF's top-to-bottom row ordering (serial_number) is preserved.
    // Keep concurrency low (3): the free Gemini tier returns 503 "overloaded" when hit
    // with too many simultaneous requests, so a small pool actually completes faster
    // than flooding it. The per-chunk budget-aware backoff rides out transient 503s.
    const POOL = Math.min(chunks.length, 3);
    console.log(`Split PDF into ${chunks.length} chunks. Processing with concurrency pool of ${POOL}...`);

    const chunkResults: any[] = new Array(chunks.length).fill(null);
    let nextIndex = 0;
    let failure: string | null = null;

    async function worker() {
      while (true) {
        if (failure) return;
        const myIndex = nextIndex++;
        if (myIndex >= chunks.length) return;
        try {
          chunkResults[myIndex] = await extractChunk(chunks[myIndex], myIndex);
          console.log(`Chunk ${myIndex + 1} extracted ${chunkResults[myIndex]?.dues?.length ?? 0} dues.`);
        } catch (err: any) {
          if (!failure) failure = err.message || String(err);
          return;
        }
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(POOL, chunks.length) }, () => worker())
    );

    if (failure) {
      console.error('Extraction failure:', failure);
      await supabase
        .from('pdf_uploads')
        .update({ status: 'failed', error_message: failure })
        .eq('id', pdf_upload_id);

      return new Response(
        JSON.stringify({ error: 'AI failed to extract dues', details: failure }),
        { status: 502, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Concatenate dues in chunk order (preserves PDF ordering).
    const allExtractedDues: any[] = [];
    let extractedBranchCode = "";
    for (const chunkData of chunkResults) {
      if (chunkData?.dues && Array.isArray(chunkData.dues)) {
        allExtractedDues.push(...chunkData.dues);
        if (chunkData.branch_code && !extractedBranchCode) extractedBranchCode = chunkData.branch_code;
      }
    }

    if (allExtractedDues.length === 0) {
      await supabase
        .from('pdf_uploads')
        .update({ status: 'failed', error_message: 'AI returned empty dues or invalid format across all chunks' })
        .eq('id', pdf_upload_id);

      return new Response(
        JSON.stringify({ error: 'AI failed to extract any due records from the text.' }),
        { status: 422, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // 5. Add due_month to all records
    const processedDues = allExtractedDues.map((due: any) => ({
      ...due,
      due_month: dueMonth,
    }));

    // 6. Force serial_number to the final global row order so ordering is guaranteed,
    //    independent of whatever the model returned per-chunk.
    processedDues.forEach((due: any, idx: number) => {
      due.serial_number = idx + 1;
    });

    console.log(`Successfully extracted and validated ${processedDues.length} dues.`);

    // 7. Bulk Upsert Dues into monthly_dues using the RPC function
    const { data: upsertResult, error: upsertError } = await supabase.rpc('bulk_upsert_dues', {
      p_user_id: ownerId,
      p_pdf_upload_id: pdf_upload_id,
      p_dues: processedDues,
    });

    if (upsertError) {
      console.error('Upsert Error:', upsertError);
      await supabase
        .from('pdf_uploads')
        .update({ status: 'failed', error_message: `Database upsert failed: ${upsertError.message}` })
        .eq('id', pdf_upload_id);

      return new Response(
        JSON.stringify({ error: 'Failed to save extracted dues to database', details: upsertError.message }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // 8. Auto-match dues with clients in the client table
    const { error: matchError } = await supabase.rpc('auto_match_dues_with_clients', {
      p_user_id: ownerId,
    });

    if (matchError) {
      console.log('Match Error:', matchError);
    }

    return new Response(
      JSON.stringify({
        success: true,
        message: 'PDF processed and dues matched successfully',
        records_extracted: processedDues.length,
        upsert_result: upsertResult,
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (err: any) {
    console.error('Unexpected error:', err);
    if (pdf_upload_id) {
      try {
        const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
        const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
        const supabase = createClient(supabaseUrl, supabaseKey);
        await supabase
          .from('pdf_uploads')
          .update({ status: 'failed', error_message: err.message || 'Unexpected error' })
          .eq('id', pdf_upload_id);
      } catch (dbErr) {
        console.error('Failed to update PDF upload status to failed:', dbErr);
      }
    }
    return new Response(
      JSON.stringify({ error: 'Internal server error', details: err.message }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
