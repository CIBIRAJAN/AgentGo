import 'dart:typed_data';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:printing/printing.dart';
import '../config/supabase_config.dart';

/// Generates a modified LIC due list PDF with phone numbers added.
class ModifiedPdfService {
  final SupabaseClient _client;
  final String? _ownerUserId;

  /// [ownerUserId] is the agent who owns the dues — set this when a manager
  /// generates an agent's list. Defaults to the logged-in user for own uploads.
  ModifiedPdfService(this._client, {String? ownerUserId}) : _ownerUserId = ownerUserId;

  String get _userId => _ownerUserId ?? _client.auth.currentUser!.id;

  /// Fetch dues with all extracted columns and phone numbers.
  /// When [pdfUploadId] is provided, only dues belonging to that specific
  /// upload are returned, preventing cross-upload contamination.
  Future<List<Map<String, dynamic>>> getDuesWithPhones(
    String dueMonth, {
    String? pdfUploadId,
  }) async {
    // 1. Fetch all dues for this month
    var query = _client.from('monthly_dues').select('''
      serial_number,
      policy_number,
      customer_name,
      premium_amount,
      gst_amount,
      total_premium,
      commission_amount,
      est_commission,
      due_month,
      due_date,
      doc,
      plan_term,
      mode,
      fup,
      fig,
      status
    ''')
        .eq('user_id', _userId)
        .eq('due_month', dueMonth);

    if (pdfUploadId != null && pdfUploadId.isNotEmpty) {
      query = query.eq('pdf_upload_id', pdfUploadId);
    }

    final response = await query
        // Deterministic ordering so the generated PDF mirrors the uploaded PDF.
        // Rows carry serial_number (the PDF's S.No). Legacy rows uploaded before
        // serial_number was populated have NULL — push them last but keep them in
        // a STABLE order (insertion order, then policy number) instead of letting
        // Postgres return them in arbitrary physical order on every generation.
        .order('serial_number', ascending: true, nullsFirst: false)
        .order('created_at', ascending: true)
        .order('policy_number', ascending: true);

    final dues = (response as List).map((e) => Map<String, dynamic>.from(e)).toList();

    // 2. Fetch ALL clients for this user with their policy numbers, phone
    //    numbers, and addresses.
    final clientsResponse = await _client
        .from('client')
        .select('"Policy_Number", mobile_number, mobile_number_cc, "Address"')
        .eq('user_id', _userId);

    // 3. Build maps of policy_number -> phone_number / address (trim to survive
    //    stray spaces).
    final phoneMap = <String, String>{};
    final addressMap = <String, String>{};
    for (final c in (clientsResponse as List)) {
      final policy = (c['Policy_Number']?.toString() ?? '').trim();
      if (policy.isEmpty) continue;

      final cc = (c['mobile_number_cc']?.toString() ?? '').trim();
      var phone = (c['mobile_number']?.toString() ?? '').trim();
      if (phone.isNotEmpty) {
        // Prepend the country code only when it isn't already there.
        if (cc.isNotEmpty && !phone.startsWith('+') && !phone.startsWith(cc)) {
          phone = '$cc$phone';
        }
        phoneMap[policy] = phone;
      }

      final address = (c['Address']?.toString() ?? '').trim();
      if (address.isNotEmpty) addressMap[policy] = address;
    }

    // 4. Merge phone numbers and addresses into dues by matching policy_number.
    for (final due in dues) {
      final policy = (due['policy_number']?.toString() ?? '').trim();
      due['phone_number'] = phoneMap[policy] ?? '';
      due['address'] = addressMap[policy] ?? '';
    }

    return dues;
  }

  /// Generate a PDF with the LIC due list + phone number column.
  /// Returns the PDF bytes.
  Future<Uint8List> generateModifiedPdf({
    required String dueMonth,
    String? pdfUploadId,
    String agentName = '',
    String agentCode = '',
    String branchCode = '',
    bool includeAddress = false,
  }) async {
    final dues = await getDuesWithPhones(dueMonth, pdfUploadId: pdfUploadId);

    // Resolve the agent's name/code from the owner record when not supplied, so
    // the header is correct even when a manager generates an agent's list.
    if (agentName.isEmpty || agentCode.isEmpty) {
      try {
        final u = await _client
            .from('user')
            .select('name, agent_code')
            .eq('id', _userId)
            .maybeSingle();
        if (u != null) {
          if (agentName.isEmpty) agentName = (u['name'] ?? '').toString();
          if (agentCode.isEmpty) agentCode = (u['agent_code'] ?? '').toString();
        }
      } catch (_) {}
    }

    final pdf = pw.Document();

    // Parse month for display
    String displayMonth = dueMonth;
    try {
      final parts = dueMonth.split('-');
      final months = [
        '', 'January', 'February', 'March', 'April', 'May', 'June',
        'July', 'August', 'September', 'October', 'November', 'December'
      ];
      displayMonth = '${months[int.parse(parts[1])]} ${parts[0]}';
    } catch (_) {}

    // Calculate totals
    double totalPremium = 0;
    double totalCommission = 0;
    for (final due in dues) {
      totalPremium += _toDouble(due['premium_amount']);
      totalCommission += _toDouble(due['est_commission']);
    }

    // Build PDF pages
    pdf.addPage(
      pw.MultiPage(
        pageFormat: PdfPageFormat.a4,
        // Tight 8pt side margins buy back ~10pt of usable width for the 12
        // columns so numbers/dates don't wrap mid-value on portrait A4.
        margin: const pw.EdgeInsets.all(8),
        // No repeating `header:` — the agent/branch block and the "Premium Due
        // List" title must appear on the FIRST page only, so they flow as the
        // first content widget instead. The table's own column headers still
        // repeat on every page (handled inside _buildTable).
        footer: (context) => _buildFooter(context),
        build: (context) => [
          _buildHeader(
            context,
            agentName: agentName,
            agentCode: agentCode,
            branchCode: branchCode,
            dueMonth: displayMonth,
            includeAddress: includeAddress,
          ),
          _buildTable(dues, includeAddress: includeAddress),
          pw.SizedBox(height: 8),
          _buildTotals(totalPremium, totalCommission, dues.length),
        ],
      ),
    );

    return pdf.save();
  }

  pw.Widget _buildHeader(
    pw.Context context, {
    required String agentName,
    required String agentCode,
    required String branchCode,
    required String dueMonth,
    bool includeAddress = false,
  }) {
    // Plain black-on-white header, matching the original LIC due list.
    final subtitle = includeAddress
        ? 'Premium Due List For $dueMonth (with Phone Numbers & Address)'
        : 'Premium Due List For $dueMonth (with Phone Numbers)';
    return pw.Column(
      crossAxisAlignment: pw.CrossAxisAlignment.start,
      children: [
        pw.Text('Branch Code: $branchCode',
            style: const pw.TextStyle(fontSize: 8, color: PdfColors.black)),
        pw.Text('Agent Name : $agentName',
            style: pw.TextStyle(
                fontSize: 9,
                fontWeight: pw.FontWeight.bold,
                color: PdfColors.black)),
        pw.Text('Agent Code : $agentCode',
            style: const pw.TextStyle(fontSize: 8, color: PdfColors.black)),
        pw.SizedBox(height: 4),
        pw.Center(
          child: pw.Text(
            subtitle,
            style: pw.TextStyle(
                fontSize: 10,
                fontWeight: pw.FontWeight.bold,
                color: PdfColors.black),
          ),
        ),
        pw.SizedBox(height: 4),
      ],
    );
  }

  pw.Widget _buildTable(List<Map<String, dynamic>> dues, {bool includeAddress = false}) {
    return pw.TableHelper.fromTextArray(
      headerAlignment: pw.Alignment.center,
      cellAlignment: pw.Alignment.centerLeft,
      // Print-readable sizing. Row density is a function of font size + row
      // height on a fixed A4 page: at these sizes MultiPage naturally lands at
      // roughly the same rows-per-page as the original readable LIC list
      // (~28 rows/page) instead of cramming ~40 tiny rows that can't be read
      // on a printout.
      headerHeight: 22,
      cellHeight: 18,
      // Tight horizontal padding (2pt/side) leaves more room for the value
      // itself, so numeric/date cells stop wrapping to a second line.
      cellPadding: const pw.EdgeInsets.symmetric(horizontal: 2, vertical: 2.5),
      headerStyle: pw.TextStyle(
        fontSize: 7.5,
        fontWeight: pw.FontWeight.bold,
        color: PdfColors.black,
      ),
      cellStyle: const pw.TextStyle(fontSize: 7, color: PdfColors.black),
      // Match the plain LIC document: white background, black text, thin black
      // grid lines (no coloured header, no alternating row tint).
      headerDecoration: const pw.BoxDecoration(color: PdfColors.white),
      border: pw.TableBorder.all(color: PdfColors.black, width: 0.5),
      headers: [
        'S.No',
        'PolicyNo',
        'Name of Assured',
        'D.o.C',
        'Pln/Tm',
        'Mod',
        'FUP',
        'Fig',
        'InstPrem',
        'Due',
        'TotPrem',
        'Phone Number',
        if (includeAddress) 'Address',
      ],
      data: List.generate(dues.length, (i) {
        final d = dues[i];
        // FUP from extracted or due_month fallback
        String fup = d['fup']?.toString() ?? '';
        if (fup.isEmpty) {
          if (d['due_date'] != null && d['due_date'].toString().isNotEmpty) {
            fup = d['due_date'].toString();
          } else if (d['due_month'] != null) {
            fup = d['due_month'].toString();
          }
        }
        // Mode short form
        String mode = d['mode']?.toString() ?? '';
        if (mode.toLowerCase().contains('half')) mode = 'Hly';
        else if (mode.toLowerCase().contains('quar')) mode = 'Qly';
        else if (mode.toLowerCase().contains('month')) mode = 'Mly';
        else if (mode.toLowerCase().contains('year')) mode = 'Yly';

        // Prefer the PDF's own S.No (serial_number); fall back to row index.
        final serial = d['serial_number'];
        final sNo = (serial != null && serial.toString().isNotEmpty)
            ? serial.toString()
            : '${i + 1}';

        return [
          sNo,
          d['policy_number']?.toString() ?? '',
          d['customer_name']?.toString() ?? '',
          d['doc']?.toString() ?? '',
          d['plan_term']?.toString() ?? '',
          mode,
          fup,
          d['fig']?.toString() ?? '',
          _formatNum(d['premium_amount']),
          _formatNum(d['commission_amount']),
          _formatNum(d['total_premium']),
          d['phone_number']?.toString() ?? '',
          if (includeAddress) d['address']?.toString() ?? '',
        ];
      }),
      // Column widths vary based on whether Address is included.
      // With Address (13 columns): Name and Phone are narrower, Address is flex.
      // Without Address (12 columns): wider columns, Phone is flex.
      columnWidths: includeAddress
          ? {
              0: const pw.FixedColumnWidth(16),    // S.No
              1: const pw.FixedColumnWidth(40),    // PolicyNo (9 digits)
              2: const pw.FixedColumnWidth(70),    // Name of Assured
              3: const pw.FixedColumnWidth(40),    // D.o.C
              4: const pw.FixedColumnWidth(26),    // Pln/Tm
              5: const pw.FixedColumnWidth(20),    // Mod
              6: const pw.FixedColumnWidth(40),    // FUP
              7: const pw.FixedColumnWidth(18),    // Fig
              8: const pw.FixedColumnWidth(28),    // InstPrem
              9: const pw.FixedColumnWidth(26),    // Due
              10: const pw.FixedColumnWidth(30),   // TotPrem
              11: const pw.FixedColumnWidth(60),   // Phone
              12: const pw.FlexColumnWidth(1),     // Address (fills remainder)
            }
          : {
              0: const pw.FixedColumnWidth(18),    // S.No
              1: const pw.FixedColumnWidth(46),    // PolicyNo (9 digits)
              2: const pw.FixedColumnWidth(90),    // Name of Assured
              3: const pw.FixedColumnWidth(44),    // D.o.C
              4: const pw.FixedColumnWidth(28),    // Pln/Tm
              5: const pw.FixedColumnWidth(22),    // Mod
              6: const pw.FixedColumnWidth(44),    // FUP
              7: const pw.FixedColumnWidth(20),    // Fig
              8: const pw.FixedColumnWidth(34),    // InstPrem
              9: const pw.FixedColumnWidth(28),    // Due
              10: const pw.FixedColumnWidth(36),   // TotPrem
              11: const pw.FlexColumnWidth(1),     // Phone (fills remainder)
            },
    );
  }

  pw.Widget _buildTotals(
      double premium, double commission, int count) {
    return pw.Container(
      padding: const pw.EdgeInsets.symmetric(vertical: 5, horizontal: 2),
      decoration: const pw.BoxDecoration(
        border: pw.Border(
          top: pw.BorderSide(color: PdfColors.black, width: 0.6),
        ),
      ),
      child: pw.Row(
        mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
        children: [
          pw.Text('Grand Total ($count policies)',
              style: pw.TextStyle(
                  fontSize: 9,
                  fontWeight: pw.FontWeight.bold,
                  color: PdfColors.black)),
          pw.Text('Premium : ${_formatNum(premium)}',
              style: const pw.TextStyle(fontSize: 9, color: PdfColors.black)),
          pw.Text('Estimated Comn : ${_formatNum(commission)}',
              style: pw.TextStyle(
                  fontSize: 9,
                  fontWeight: pw.FontWeight.bold,
                  color: PdfColors.black)),
        ],
      ),
    );
  }

  pw.Widget _buildFooter(pw.Context context) {
    return pw.Container(
      alignment: pw.Alignment.centerRight,
      child: pw.Text(
        'Page ${context.pageNumber} of ${context.pagesCount} | Generated by AgentGo',
        style: pw.TextStyle(fontSize: 7, color: PdfColors.grey),
      ),
    );
  }

  /// Share/Print the generated PDF.
  Future<void> shareModifiedPdf({
    required String dueMonth,
    String? pdfUploadId,
    String agentName = '',
    String agentCode = '',
    String branchCode = '',
    bool includeAddress = false,
  }) async {
    final bytes = await generateModifiedPdf(
      dueMonth: dueMonth,
      pdfUploadId: pdfUploadId,
      agentName: agentName,
      agentCode: agentCode,
      branchCode: branchCode,
      includeAddress: includeAddress,
    );

    await Printing.sharePdf(
      bytes: bytes,
      filename: 'AgentGo_DueList_$dueMonth.pdf',
    );
  }



  /// Upload modified PDF to Supabase storage.
  Future<String> uploadModifiedPdf({
    required Uint8List bytes,
    required String dueMonth,
  }) async {
    final fileName = 'modified_due_list_$dueMonth.pdf';
    final storagePath = '$_userId/modified/$fileName';

    await _client.storage.from(SupabaseConfig.pdfBucket).uploadBinary(
          storagePath,
          bytes,
          fileOptions: const FileOptions(
            upsert: true,
            contentType: 'application/pdf',
          ),
        );

    return await _client.storage
        .from(SupabaseConfig.pdfBucket)
        .createSignedUrl(storagePath, 315360000); // 10 years
  }

  static double _toDouble(dynamic value) {
    if (value == null) return 0;
    if (value is num) return value.toDouble();
    return double.tryParse(value.toString()) ?? 0;
  }

  static String _formatNum(dynamic value) {
    final v = _toDouble(value);
    if (v == v.truncateToDouble()) return v.toInt().toString();
    return v.toStringAsFixed(2);
  }

  static String _formatDate(dynamic value) {
    if (value == null || value.toString().isEmpty) return '';
    try {
      final dt = DateTime.parse(value.toString());
      return '${dt.day.toString().padLeft(2, '0')}/${dt.month.toString().padLeft(2, '0')}/${dt.year.toString().substring(2)}';
    } catch (_) {
      return value.toString();
    }
  }
}
