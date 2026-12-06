import 'package:url_launcher/url_launcher.dart';

import '../services/app_content_service.dart';

/// Helper for launching phone calls, WhatsApp, and URLs.
class UrlLauncherHelper {
  UrlLauncherHelper._();

  /// Make a phone call.
  static Future<bool> makeCall(String phoneNumber) async {
    final uri = Uri(scheme: 'tel', path: phoneNumber);
    try {
      return await launchUrl(uri);
    } catch (_) {
      return false;
    }
  }

  /// Open WhatsApp with a pre-filled message.
  static Future<bool> openWhatsApp({
    required String phoneNumber,
    String? message,
  }) async {
    // Remove spaces and special characters, keep + and digits
    final cleanNumber = phoneNumber.replaceAll(RegExp(r'[^\+\d]'), '');

    final uri = Uri.parse(
      'https://wa.me/$cleanNumber${message != null ? '?text=${Uri.encodeComponent(message)}' : ''}',
    );

    try {
      return await launchUrl(uri, mode: LaunchMode.externalApplication);
    } catch (_) {
      return false;
    }
  }

  /// Send an SMS.
  static Future<bool> sendSms(String phoneNumber, {String? body}) async {
    final uri = Uri(
      scheme: 'sms',
      path: phoneNumber,
      queryParameters: body != null ? {'body': body} : null,
    );
    try {
      return await launchUrl(uri);
    } catch (_) {
      return false;
    }
  }

  /// Send an email.
  static Future<bool> sendEmail(String email, {String? subject, String? body}) async {
    final uri = Uri(
      scheme: 'mailto',
      path: email,
      query: {
        if (subject != null) 'subject': subject,
        if (body != null) 'body': body,
      }.entries.map((e) => '${e.key}=${Uri.encodeComponent(e.value)}').join('&'),
    );
    try {
      return await launchUrl(uri);
    } catch (_) {
      return false;
    }
  }

  /// Open a generic URL in browser.
  static Future<bool> openUrl(String url) async {
    final uri = Uri.tryParse(url);
    if (uri == null) return false;
    try {
      return await launchUrl(uri, mode: LaunchMode.externalApplication);
    } catch (_) {
      return false;
    }
  }

  /// Build the premium reminder message.
  ///
  /// Uses the `whatsapp_reminder_template` value from the `app_content` table
  /// when present, so the message can be edited in Supabase without rebuilding
  /// the app. Falls back to the built-in default if the template is missing.
  static Future<String> premiumReminderMessageDynamic({
    required String clientName,
    required String policyNumber,
    required String amount,
    required String dueMonth,
    String? agentName,
  }) async {
    final template = await AppContentService.get('whatsapp_reminder_template');
    if (template != null && template.trim().isNotEmpty) {
      return _fillTemplate(
        template,
        clientName: clientName,
        policyNumber: policyNumber,
        amount: amount,
        dueMonth: dueMonth,
        agentName: agentName,
      );
    }
    return premiumReminderMessage(
      clientName: clientName,
      policyNumber: policyNumber,
      amount: amount,
      dueMonth: dueMonth,
      agentName: agentName,
    );
  }

  /// Substitute `{placeholder}` tokens in [template]. Any line that is left as
  /// a bare "By" (because no agent name is set) is dropped.
  static String _fillTemplate(
    String template, {
    required String clientName,
    required String policyNumber,
    required String amount,
    required String dueMonth,
    String? agentName,
  }) {
    final out = template
        .replaceAll('{clientName}', clientName)
        .replaceAll('{policyNumber}', policyNumber)
        .replaceAll('{amount}', amount)
        .replaceAll('{dueMonth}', dueMonth)
        .replaceAll('{agentName}', (agentName ?? '').trim());
    return out
        .split('\n')
        .where((line) => line.trim() != 'By')
        .join('\n');
  }

  /// Built-in default premium reminder message (fallback).
  static String premiumReminderMessage({
    required String clientName,
    required String policyNumber,
    required String amount,
    required String dueMonth,
    String? agentName,
  }) {
    final signoff =
        (agentName != null && agentName.trim().isNotEmpty) ? 'By ${agentName.trim()}\n' : '';
    return '''Dear $clientName,

This is a friendly reminder that your LIC premium is due.

Policy No: $policyNumber
Amount: $amount
Due Month: $dueMonth

Please pay your premium at the earliest to keep your policy active.
${signoff}Thank you!''';
  }
}
