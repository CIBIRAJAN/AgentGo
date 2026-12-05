import 'package:supabase_flutter/supabase_flutter.dart';

/// Result of an auto-call attempt.
class AutoCallResult {
  final bool success;
  final String? error;

  /// 'upgrade_required' or 'limit_reached' when the plan blocks the call.
  final String? code;

  const AutoCallResult({required this.success, this.error, this.code});
}

class AutoCallService {
  /// Supabase Edge Function that places the call through ElevenLabs.
  /// It checks the signed-in user, looks up the client's phone number in the
  /// database, enforces plan limits, and writes call_logs + reminders.
  static const String _functionName = 'trigger-auto-call';

  /// Trigger an AI auto-call for a client.
  ///
  /// [phoneNumber] and [clientName] are kept for API compatibility, but the
  /// server always uses the phone number stored on the client record.
  static Future<AutoCallResult> triggerAutoCall({
    required String clientName,
    required String phoneNumber,
    required String policyNumber,
    required double amountDue,
    required String dueMonth,
    String? clientId,
    String? dueId,
    bool isOverdue = false,
    int overdueMonths = 0,
  }) async {
    // The server resolves the client from the due or the policy number
    // when the due is not linked to a client yet.
    if (clientId == null && dueId == null && policyNumber.trim().isEmpty) {
      return const AutoCallResult(
        success: false,
        error: 'This due is not linked to a client. Link it in the Clients tab first.',
      );
    }

    try {
      final response = await Supabase.instance.client.functions.invoke(
        _functionName,
        body: {
          'client_id': clientId,
          'due_id': dueId,
          'client_name': clientName,
          'policy_number': policyNumber,
          'amount_due': amountDue,
          'due_month': dueMonth,
          'is_overdue': isOverdue,
          'overdue_months': overdueMonths,
        },
      );

      final data = response.data;
      if (data is Map && data['success'] == true) {
        return const AutoCallResult(success: true);
      }
      return AutoCallResult(
        success: false,
        error: data is Map ? data['error']?.toString() : 'Unknown error',
        code: data is Map ? data['code']?.toString() : null,
      );
    } on FunctionException catch (e) {
      final details = e.details;
      return AutoCallResult(
        success: false,
        error: details is Map
            ? (details['error']?.toString() ?? 'Call failed (${e.status})')
            : 'Call failed (${e.status})',
        code: details is Map ? details['code']?.toString() : null,
      );
    } catch (e) {
      return AutoCallResult(success: false, error: 'Could not reach the server: $e');
    }
  }
}
