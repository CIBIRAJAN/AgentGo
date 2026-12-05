import 'dart:typed_data';
import 'package:flutter/foundation.dart';
import 'package:syncfusion_flutter_pdf/pdf.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

/// Reports processing progress: [progress] is 0..1, [message] is a status label.
typedef PdfProgress = void Function(double progress, String message);

/// Extracts due data from an LIC PDF and sends it to the Edge Function.
class PdfProcessingService {
  final SupabaseClient _client;

  PdfProcessingService(this._client);

  /// Extract dues from an LIC PDF entirely on-device (no AI, no network quota)
  /// and save them via the bulk_upsert_dues RPC.
  ///
  /// This replaces the previous Gemini/OpenAI edge-function path, which became
  /// unreliable once Google set the free-tier quota to 0. Parsing locally is
  /// instant, free, and—because we keep the PDF's exact row order—guarantees the
  /// generated "modified" PDF matches the uploaded one.
  Future<Map<String, dynamic>> processPdf({
    required Uint8List pdfBytes,
    required String pdfUploadId,
    required String dueMonth,
    String? targetUserId, // Which agent is this for?
    PdfProgress? onProgress,
  }) async {
    final ownerId = targetUserId ?? _client.auth.currentUser!.id;

    try {
      onProgress?.call(0.08, 'Reading PDF…');
      // 1. Extract text line-by-line (preserves row structure & order).
      final lines = _extractTextLines(pdfBytes);
      debugPrint('Local parse: extracted ${lines.length} text lines from PDF.');

      // Temporary diagnostic: dump the first lines so we can verify the parser
      // matches the real LIC layout. Safe to remove once parsing is confirmed.
      if (kDebugMode) {
        final sample = lines.take(8).toList();
        for (int i = 0; i < sample.length; i++) {
          debugPrint('LINE[$i] ${sample[i]}');
        }
      }

      if (lines.isEmpty) {
        throw Exception(
            'Could not read any text from the PDF. It may be a scanned image rather than a digital due list.');
      }

      onProgress?.call(0.3, 'Parsing policies…');
      // 2. Parse the LIC due list deterministically.
      final dues = _parseLicDueList(lines, dueMonth);
      debugPrint('Local parse: matched ${dues.length} policy rows.');
      if (kDebugMode) {
        for (final d in dues.take(3)) {
          debugPrint('PARSED -> $d');
        }
      }

      if (dues.isEmpty) {
        throw Exception(
            'No policy rows found in the PDF. The format may differ from a standard LIC premium due list.');
      }

      // 3. Stamp serial_number = exact PDF row order (1-based) + due month.
      for (int i = 0; i < dues.length; i++) {
        dues[i]['serial_number'] = i + 1;
        dues[i]['due_month'] = dueMonth;
      }

      // 4. Save via the same RPC the server used (upserts, sets serial_number,
      //    marks the upload completed, and links clients by policy number).
      onProgress?.call(0.55, 'Saving ${dues.length} records…');
      int records = dues.length;
      try {
        final result = await _client.rpc('bulk_upsert_dues', params: {
          'p_user_id': ownerId,
          'p_pdf_upload_id': pdfUploadId,
          'p_dues': dues,
        });
        if (result is Map && result['total'] != null) {
          records = (result['total'] as num).toInt();
        }
      } on PostgrestException catch (e) {
        // The RPC blocks managers acting for another agent; fall back to direct
        // inserts (RLS still allows managed inserts) in that case.
        debugPrint('bulk_upsert_dues RPC failed (${e.message}); falling back to direct insert.');
        final fallback = await _directInsert(dues, pdfUploadId, dueMonth,
            targetUserId: targetUserId, onProgress: onProgress);
        records = (fallback['records'] as int?) ?? dues.length;
      }

      // 5. Auto-match dues with existing clients (non-fatal).
      onProgress?.call(0.95, 'Matching clients…');
      try {
        await _client.rpc('auto_match_dues_with_clients', params: {'p_user_id': ownerId});
      } catch (e) {
        debugPrint('auto_match_dues_with_clients failed (non-fatal): $e');
      }

      onProgress?.call(1.0, 'Completed');
      return {'success': true, 'records': records};
    } catch (e) {
      debugPrint('Local PDF processing failed: $e');
      // Reflect the failure on the upload record so the UI shows it.
      try {
        await _client.from('pdf_uploads').update({
          'status': 'failed',
          'error_message': e.toString(),
        }).eq('id', pdfUploadId);
      } catch (_) {}
      rethrow;
    }
  }

  /// Process a commission/salary PDF to mark dues as paid.
  Future<Map<String, dynamic>> processCommissionPdf({
    required Uint8List pdfBytes,
    required String commissionUploadId,
    String? targetUserId,
    PdfProgress? onProgress,
  }) async {
    final ownerId = targetUserId ?? _client.auth.currentUser!.id;

    onProgress?.call(0.12, 'Reading PDF…');
    // 1. Extract text lines
    final allLines = _extractTextLines(pdfBytes);

    onProgress?.call(0.35, 'Finding paid policies…');
    // 2. Extract unique 9-digit policy numbers
    final policyRe = RegExp(r'\b(\d{9})\b');
    final policyNumbers = <String>{};
    
    for (final line in allLines) {
      final matches = policyRe.allMatches(line);
      for (final match in matches) {
        policyNumbers.add(match.group(1)!);
      }
    }
    
    if (policyNumbers.isEmpty) {
      throw Exception('No policy numbers found in the commission PDF.');
    }
    
    // 3. Extract Summary Totals
    double totalPremium = 0;
    double totalCommission = 0;
    double netPayable = 0;
    double incomeTax = 0;

    for (final line in allLines) {
      if (line.contains('Total Premium and Commission') || line.contains('Total Premium & Commission')) {
        final matches = RegExp(r'([\d,]+\.\d{2})').allMatches(line);
        if (matches.length >= 2) {
          totalPremium =
              double.tryParse(matches.elementAt(0).group(0)!.replaceAll(',', '')) ?? 0;
          totalCommission =
              double.tryParse(matches.elementAt(1).group(0)!.replaceAll(',', '')) ?? 0;
        }
      } else if (line.contains('Income Tax')) {
        final matches = RegExp(r'([\d,]+\.\d{2})').allMatches(line);
        if (matches.isNotEmpty) {
          incomeTax =
              double.tryParse(matches.last.group(0)!.replaceAll(',', '')) ?? 0;
        }
      } else if (line.contains('Net Payable')) {
        final matches = RegExp(r'([\d,]+\.\d{2})').allMatches(line);
        if (matches.isNotEmpty) {
          netPayable =
              double.tryParse(matches.last.group(0)!.replaceAll(',', '')) ?? 0;
        }
      }
    }

    // 4. Cross-reference with Dues list
    final matchingDues = await _client
        .from('monthly_dues')
        .select('policy_number, customer_name, status')
        .eq('user_id', ownerId)
        .inFilter('policy_number', policyNumbers.toList());

    final matchedPolicies = (matchingDues as List).map((d) => d['policy_number'] as String).toSet();
    final unmatchedPoliciesInPdf = policyNumbers.where((p) => !matchedPolicies.contains(p)).toList();

    // 5. Update monthly_dues: mark as paid if policy matches
    // We update dues that are currently 'pending' or 'overdue'
    onProgress?.call(0.7, 'Marking dues as paid…');
    int updatedCount = 0;

    final response = await _client
        .from('monthly_dues')
        .update({
          'status': 'paid',
          'payment_date': DateTime.now().toIso8601String(),
          'updated_at': DateTime.now().toIso8601String(),
        })
        .eq('user_id', ownerId)
        .inFilter('policy_number', policyNumbers.toList())
        .neq('status', 'paid') // Only update if not already paid
        .select('id');

    updatedCount = (response as List).length;

    // 6. Update commission_upload records
    onProgress?.call(0.95, 'Finalizing…');
    await _client.from('commission_uploads').update({
      'records_count': policyNumbers.length,
      'total_premium': totalPremium,
      'total_commission': totalCommission,
      'net_payable': netPayable,
      'income_tax': incomeTax,
      'status': 'processed',
    }).eq('id', commissionUploadId);

    onProgress?.call(1.0, 'Completed');

    return {
      'success': true,
      'policy_count': policyNumbers.length,
      'marked_paid': updatedCount,
      'total_commission': totalCommission,
      'net_payable': netPayable,
      'income_tax': incomeTax,
      'matched_policies': matchedPolicies.toList(),
      'unmatched_policies': unmatchedPoliciesInPdf,
      'dues_details': matchingDues,
    };
  }

  /// Direct insert with all extracted columns.
  Future<Map<String, dynamic>> _directInsert(
    List<Map<String, dynamic>> dues,
    String pdfUploadId,
    String dueMonth, {
    String? targetUserId,
    PdfProgress? onProgress,
  }) async {
    final ownerId = targetUserId ?? _client.auth.currentUser!.id;
    int count = 0;

    for (int idx = 0; idx < dues.length; idx++) {
      final due = dues[idx];
      // Smoothly advance the bar across the 0.55–0.90 band as rows are written.
      onProgress?.call(
          0.55 + 0.35 * (idx / dues.length), 'Saving ${idx + 1} of ${dues.length}…');
      try {
        final existing = await _client
            .from('monthly_dues')
            .select('id')
            .eq('user_id', ownerId)
            .eq('policy_number', due['policy_number'])
            .eq('due_month', dueMonth)
            .maybeSingle();

        final record = {
          'user_id': ownerId,
          'pdf_upload_id': pdfUploadId,
          'policy_number': due['policy_number'],
          'customer_name': due['customer_name'],
          'premium_amount': due['premium_amount'] ?? 0,
          'gst_amount': due['gst_amount'] ?? 0,
          'total_premium': due['total_premium'] ?? 0,
          'commission_amount': due['commission_amount'] ?? 0,
          'due_month': dueMonth,
          'doc': due['doc'],
          'plan_term': due['plan_term'],
          'mode': due['mode'],
          'fup': due['fup'],
          'fig': due['fig'],
          'est_commission': due['est_commission'] ?? 0,
          'serial_number': due['serial_number'],
          'status': 'pending',
        };

        if (existing == null) {
          await _client.from('monthly_dues').insert(record);
        } else {
          record.remove('user_id');
          record.remove('status');
          await _client.from('monthly_dues').update(record).eq('id', existing['id']);
        }
        count++;
      } catch (e) {
        debugPrint('Failed to insert due ${due['policy_number']}: $e');
      }
    }

    // Try auto-matching with clients
    try {
      await _client.rpc('auto_match_dues_with_clients', params: {
        'p_user_id': ownerId,
      });
    } catch (_) {}

    await _client.from('pdf_uploads').update({
      'status': 'completed',
      'records_extracted': count,
      'processed_at': DateTime.now().toIso8601String(),
    }).eq('id', pdfUploadId);

    return {'success': true, 'records': count};
  }

  /// Extract text lines from PDF preserving row structure.
  List<String> _extractTextLines(Uint8List bytes) {
    final document = PdfDocument(inputBytes: bytes);
    final extractor = PdfTextExtractor(document);
    final allLines = <String>[];

    for (int i = 0; i < document.pages.count; i++) {
      final lines = extractor.extractTextLines(startPageIndex: i);
      for (final line in lines) {
        allLines.add(line.text.trim());
      }
    }

    document.dispose();
    return allLines;
  }

  /// Parse LIC Premium Due List format.
  /// Expected columns: S.No PolicyNo NameOfAssured D.o.C Pln/Tm Mod FUP Fig InstPrem Due GST TotPrem EstCom
  List<Map<String, dynamic>> _parseLicDueList(
      List<String> lines, String dueMonth) {
    final dues = <Map<String, dynamic>>[];
    final policyRe = RegExp(r'\b(\d{9})\b');
    // A record starts with: serial number + 9-digit policy number.
    final startRe = RegExp(r'^\s*\d{1,4}\s+\d{9}\b');
    // A date glued onto preceding text, e.g. "J.SURESHBABU01/05/2017".
    final gluedDateRe = RegExp(r'([A-Za-z])(\d{1,2}/\d{1,2}/\d{4})');

    // 1. Reassemble logical rows. The PDF text extractor sometimes wraps a
    //    single record across 2-3 lines (policy on one line, name/data on the
    //    next). Merge everything between two record-start lines into one row.
    final rows = <String>[];
    String? current;
    void flush() {
      if (current != null) {
        rows.add(current!.replaceAllMapped(gluedDateRe, (m) => '${m[1]} ${m[2]}'));
        current = null;
      }
    }

    for (final raw in lines) {
      final line = raw.trim();
      if (line.isEmpty) continue;
      if (_isHeaderOrFooter(line)) {
        flush();
        continue;
      }
      if (startRe.hasMatch(line)) {
        flush();
        current = line;
      } else if (current != null) {
        // Continuation of the current record (wrapped name/data).
        current = '$current $line';
      }
    }
    flush();

    // 2. Parse each reassembled row.
    for (final row in rows) {
      final policyMatch = policyRe.firstMatch(row);
      if (policyMatch == null) continue;
      final parsed = _parseRow(row, policyMatch.group(1)!, policyMatch);
      if (parsed != null) {
        parsed['due_month'] = dueMonth;
        dues.add(parsed);
      }
    }

    return dues;
  }

  bool _isHeaderOrFooter(String line) {
    final lower = line.toLowerCase();
    return lower.contains('page no') ||
        lower.contains('page total') ||
        lower.contains('grand total') ||
        lower.contains('premium due list') ||
        lower.contains('branch code') ||
        lower.contains('agent name') ||
        lower.contains('agent code') ||
        lower.contains('s.no') ||
        lower.contains('policyno') ||
        lower.contains('name of assured') ||
        lower.contains('fy -') ||
        lower.contains('st->') ||
        lower.contains('lp :') ||
        lower.contains('mt :') ||
        lower.contains('lic') ||
        lower.contains('premium :') ||
        lower.contains('g s t') ||
        lower.contains('estimated');
  }

  /// Parse a single row from the LIC PDF.
  /// Format: SNo PolicyNo Name D.o.C Pln/Tm Mod FUP Fig InstPrem Due GST TotPrem EstCom
  Map<String, dynamic>? _parseRow(
      String line, String policyNumber, Match policyMatch) {
    // Get text before and after policy number
    final beforePolicy = line.substring(0, policyMatch.start).trim();
    final afterPolicy = line.substring(policyMatch.end).trim();

    // After policy number: Name ... D.o.C Pln/Tm Mod FUP Fig InstPrem Due GST TotPrem EstCom
    // Split into tokens
    final tokens = afterPolicy.split(RegExp(r'\s+')).where((t) => t.isNotEmpty).toList();

    if (tokens.isEmpty) return null;

    // The name spans every token from the policy number up to the first date
    // (the D.o.C column). This reliably keeps suffixes that are NOT plain words —
    // "[LA]", "(L.A)", "[L.A]" — as well as "SO <father>" / "WO <husband>" parts.
    String customerName = '';
    int dataStartIndex;
    final firstDateIdx = tokens.indexWhere(_isDateToken);
    if (firstDateIdx > 0) {
      dataStartIndex = firstDateIdx;
    } else {
      // Fallback (no date found): take leading name-like tokens, allowing the
      // bracketed "[LA]"/"(LA)" markers.
      int j = 0;
      while (j < tokens.length &&
          RegExp(r'^[\[(A-Za-z]').hasMatch(tokens[j]) &&
          !_isDateToken(tokens[j]) &&
          !_isModeToken(tokens[j]) &&
          !_isFigToken(tokens[j])) {
        j++;
      }
      dataStartIndex = j;
    }
    customerName = tokens.sublist(0, dataStartIndex).join(' ');

    // Remaining tokens after the name (D.o.C onward).
    final dataTokens = tokens.sublist(dataStartIndex);

    // Parse data tokens
    // Expected order: D.o.C, Pln/Tm, Mod, FUP, Fig, InstPrem, Due, GST, TotPrem, EstCom
    String doc = '';
    String planTerm = '';
    String mode = '';
    String fup = '';
    String fig = '';
    double instPrem = 0;
    double due = 0;
    double gst = 0;
    double totPrem = 0;
    double estCom = 0;

    // Identify each token based on its pattern
    final dateTokens = <String>[];
    final numberTokens = <double>[];
    String modeToken = '';
    String figToken = '';
    String planTermToken = '';

    for (final token in dataTokens) {
      if (_isDateToken(token)) {
        dateTokens.add(token);
      } else if (_isModeToken(token)) {
        modeToken = token;
      } else if (_isFigToken(token)) {
        figToken = token;
      } else if (_isPlanTermToken(token)) {
        planTermToken = token;
      } else {
        // Try to parse as number
        final numVal = double.tryParse(token.replaceAll(',', ''));
        if (numVal != null) {
          numberTokens.add(numVal);
        } else {
          // Could be plan/term like "736/21" or "945/79"
          if (RegExp(r'^\d+/\d+$').hasMatch(token)) {
            planTermToken = token;
          }
        }
      }
    }

    // Assign dates: first = D.o.C, second = FUP
    if (dateTokens.isNotEmpty) doc = dateTokens[0];
    if (dateTokens.length > 1) fup = dateTokens[1];

    // Mode
    mode = modeToken;

    // Fig
    fig = figToken;

    // Plan/Term
    planTerm = planTermToken;

    // Numbers: InstPrem, Due, GST, TotPrem, EstCom
    if (numberTokens.length >= 5) {
      instPrem = numberTokens[0];
      due = numberTokens[1];
      gst = numberTokens[2];
      totPrem = numberTokens[3];
      estCom = numberTokens[4];
    } else if (numberTokens.length == 4) {
      instPrem = numberTokens[0];
      due = numberTokens[1];
      gst = numberTokens[2];
      totPrem = numberTokens[3];
    } else if (numberTokens.length == 3) {
      instPrem = numberTokens[0];
      gst = numberTokens[1];
      totPrem = numberTokens[2];
    } else if (numberTokens.length == 2) {
      instPrem = numberTokens[0];
      totPrem = numberTokens[1];
    } else if (numberTokens.length == 1) {
      instPrem = numberTokens[0];
      totPrem = numberTokens[0];
    }

    return {
      'policy_number': policyNumber,
      'customer_name': customerName.isNotEmpty ? customerName : null,
      'doc': doc.isNotEmpty ? doc : null,
      'plan_term': planTerm.isNotEmpty ? planTerm : null,
      'mode': mode.isNotEmpty ? mode : null,
      'fup': fup.isNotEmpty ? fup : null,
      'fig': fig.isNotEmpty ? fig : null,
      'premium_amount': instPrem,
      'gst_amount': gst,
      'total_premium': totPrem > 0 ? totPrem : instPrem,
      'commission_amount': due,
      'est_commission': estCom,
    };
  }

  bool _isDateToken(String token) {
    // Matches DD/MM/YYYY or MM/YYYY or DD/MM/YY
    return RegExp(r'^\d{1,2}/\d{1,2}/?\d{2,4}$').hasMatch(token) ||
        RegExp(r'^\d{2}/\d{4}$').hasMatch(token);
  }

  bool _isModeToken(String token) {
    final t = token.toLowerCase();
    return t == 'hly' || t == 'qly' || t == 'mly' || t == 'yly' ||
        t == 'half' || t == 'quarterly' || t == 'monthly' || t == 'yearly';
  }

  bool _isFigToken(String token) {
    final t = token.toUpperCase();
    return t == 'FY' || t == 'ST' || t == 'LP' || t == 'MT';
  }

  bool _isPlanTermToken(String token) {
    return RegExp(r'^\d{3}/\d{2}$').hasMatch(token);
  }
}

