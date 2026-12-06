import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../../config/theme/app_colors.dart';
import '../../providers/agent_provider.dart';
import '../../providers/user_provider.dart';
import '../../services/analytics_service.dart';
import '../../utils/formatters.dart';
import '../../utils/url_launcher_helper.dart';

/// Full-page list of AI auto calls.
///
/// [responded] = true lists calls where the client answered and the whole
/// reminder played (the AI ended the call). false lists every other call:
/// not answered, busy, rejected, or cut by the client before the end.
/// Tapping a row opens a popup with the details or the failure reason.
class CallLogsScreen extends ConsumerStatefulWidget {
  final bool responded;
  const CallLogsScreen({super.key, required this.responded});

  @override
  ConsumerState<CallLogsScreen> createState() => _CallLogsScreenState();
}

class _CallLogsScreenState extends ConsumerState<CallLogsScreen> {
  late Future<List<Map<String, dynamic>>> _future;

  Color get _color => widget.responded ? AppColors.success : AppColors.error;

  @override
  void initState() {
    super.initState();
    _future = _load();
  }

  Future<List<Map<String, dynamic>>> _load() async {
    final ids = ref.read(agentProvider).targetUserIds;
    final service = AnalyticsService(Supabase.instance.client, targetUserIds: ids);
    await service.syncCallStatus();
    return service.getCallLogDetails(widget.responded);
  }

  Future<void> _refresh() async {
    final f = _load();
    setState(() => _future = f);
    await f;
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: Text(
          widget.responded ? 'Responded Calls' : 'Failed Calls',
          style: const TextStyle(fontWeight: FontWeight.w800),
        ),
        centerTitle: true,
      ),
      body: RefreshIndicator(
        onRefresh: _refresh,
        child: FutureBuilder<List<Map<String, dynamic>>>(
          future: _future,
          builder: (context, snapshot) {
            if (snapshot.connectionState == ConnectionState.waiting) {
              return const Center(child: CircularProgressIndicator());
            }
            if (snapshot.hasError) {
              return _message('Could not load calls. Pull down to try again.');
            }
            final logs = snapshot.data ?? [];
            if (logs.isEmpty) {
              return _message(widget.responded
                  ? 'No responded calls yet.'
                  : 'No failed calls. Every call so far was answered and completed.');
            }
            return ListView.separated(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 32),
              itemCount: logs.length + 1,
              separatorBuilder: (_, __) => const SizedBox(height: 10),
              itemBuilder: (context, i) {
                if (i == 0) return _summaryBanner(logs.length);
                return _callTile(logs[i - 1]);
              },
            );
          },
        ),
      ),
    );
  }

  Widget _message(String text) {
    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      children: [
        const SizedBox(height: 120),
        Icon(widget.responded ? Icons.phone_callback_rounded : Icons.phone_disabled_rounded,
            size: 56, color: AppColors.textTertiary),
        const SizedBox(height: 16),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 40),
          child: Text(text,
              textAlign: TextAlign.center,
              style: const TextStyle(color: AppColors.textSecondary, fontSize: 15)),
        ),
      ],
    );
  }

  Widget _summaryBanner(int count) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: _color.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: _color.withValues(alpha: 0.25)),
      ),
      child: Row(
        children: [
          Icon(widget.responded ? Icons.verified_rounded : Icons.info_outline_rounded, color: _color),
          const SizedBox(width: 12),
          Expanded(
            child: Text(
              widget.responded
                  ? '$count call${count == 1 ? '' : 's'} answered. The full reminder played and the AI ended the call.'
                  : '$count call${count == 1 ? '' : 's'} did not complete. Tap a client to see why.',
              style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: AppColors.textPrimary),
            ),
          ),
        ],
      ),
    );
  }

  Widget _callTile(Map<String, dynamic> log) {
    final name = (log['client']?['full_name'] as String?)?.trim();
    final date = DateTime.tryParse(log['created_at'] ?? '')?.toLocal();
    final duration = (log['duration'] as num?)?.toInt() ?? 0;
    final src = _sourceLabel(log);
    final subtitle = (widget.responded
            ? '${Formatters.dateTime(date)} · $duration sec'
            : '${Formatters.dateTime(date)} · ${_shortReason(log)}') +
        (src == null ? '' : ' · $src');

    return Material(
      color: AppColors.surface,
      borderRadius: BorderRadius.circular(16),
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: () => _showDetails(log),
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Row(
            children: [
              CircleAvatar(
                radius: 22,
                backgroundColor: _color.withValues(alpha: 0.12),
                child: Icon(widget.responded ? Icons.phone_in_talk_rounded : _failIcon(log), color: _color, size: 20),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(name?.isNotEmpty == true ? name! : 'Unknown client',
                        style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
                    const SizedBox(height: 3),
                    Text(subtitle,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(color: AppColors.textSecondary, fontSize: 12)),
                  ],
                ),
              ),
              const Icon(Icons.chevron_right_rounded, color: AppColors.textTertiary),
            ],
          ),
        ),
      ),
    );
  }

  String _shortReason(Map<String, dynamic> log) {
    switch (log['status']) {
      case 'no-answer':
        return 'Not answered';
      case 'busy':
        return 'Busy / rejected';
    }
    if (log['ended_by'] == 'client') return 'Cut by client';
    return 'Failed';
  }

  IconData _failIcon(Map<String, dynamic> log) {
    switch (log['status']) {
      case 'no-answer':
        return Icons.phone_missed_rounded;
      case 'busy':
        return Icons.phone_locked_rounded;
    }
    if (log['ended_by'] == 'client') return Icons.call_end_rounded;
    return Icons.phone_disabled_rounded;
  }

  String? _sourceLabel(Map<String, dynamic> log) {
    switch (log['source']) {
      case 'bulk':
        return 'Bulk';
      case 'scheduled':
        return 'Scheduled';
      case 'retry':
        return 'Retry ${log['retry_count'] ?? ''}'.trim();
    }
    return null;
  }

  bool _hasRecording(Map<String, dynamic> log) =>
      log['conversation_id'] != null && ((log['duration'] as num?)?.toInt() ?? 0) > 0;

  Future<void> _playRecording(Map<String, dynamic> log) async {
    final messenger = ScaffoldMessenger.of(context);
    messenger.showSnackBar(const SnackBar(content: Text('Getting the recording...'), duration: Duration(seconds: 2)));
    try {
      final res = await Supabase.instance.client.functions
          .invoke('call-audio', body: {'call_log_id': log['id']});
      final url = res.data is Map ? res.data['url'] as String? : null;
      if (url == null) throw Exception(res.data is Map ? res.data['error'] : 'No recording');
      final ok = await UrlLauncherHelper.openUrl(url);
      if (!ok) throw Exception('Could not open the audio player');
    } on FunctionException catch (e) {
      final d = e.details;
      messenger.showSnackBar(SnackBar(
          content: Text(d is Map ? '${d['error']}' : 'No recording available.'),
          backgroundColor: AppColors.error));
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text('$e'), backgroundColor: AppColors.error));
    }
  }

  /// WhatsApp fallback when the AI call did not get through.
  Future<void> _sendWhatsApp(Map<String, dynamic> log) async {
    final client = log['client'] as Map<String, dynamic>?;
    final due = log['due'] as Map<String, dynamic>?;
    final raw = (client?['mobile_number'] ?? log['phone_number'] ?? '').toString();
    if (raw.trim().isEmpty) {
      ScaffoldMessenger.of(context)
          .showSnackBar(const SnackBar(content: Text('No phone number for this client.')));
      return;
    }
    final digits = raw.replaceAll(RegExp(r'[^\d+]'), '');
    final phone = digits.startsWith('+')
        ? digits
        : '${client?['mobile_number_cc'] ?? '+91'}${digits.length > 10 ? digits.substring(digits.length - 10) : digits}';
    final amount = (due?['total_premium'] as num?);
    final message = await UrlLauncherHelper.premiumReminderMessageDynamic(
      clientName: (client?['full_name'] ?? 'Sir/Madam').toString(),
      policyNumber: '${log['policy_number'] ?? '-'}',
      amount: amount == null ? '-' : Formatters.currency(amount.toDouble()),
      dueMonth: Formatters.dueMonth(due?['due_month'] as String?),
      agentName: ref.read(userProvider).value?.name,
    );
    final ok = await UrlLauncherHelper.openWhatsApp(
      phoneNumber: phone,
      message: message,
    );
    if (!ok && mounted) {
      ScaffoldMessenger.of(context)
          .showSnackBar(const SnackBar(content: Text('WhatsApp is not installed.')));
    }
  }

  String _endedByText(Map<String, dynamic> log) {
    switch (log['ended_by']) {
      case 'ai':
        return 'AI, after the full message';
      case 'client':
        return 'Client, before the message finished';
      case 'network':
        return 'Not connected';
    }
    return '-';
  }

  void _showDetails(Map<String, dynamic> log) {
    final name = (log['client']?['full_name'] as String?)?.trim();
    final date = DateTime.tryParse(log['created_at'] ?? '')?.toLocal();
    final duration = (log['duration'] as num?)?.toInt() ?? 0;
    final phone = log['phone_number'] ?? log['client']?['mobile_number'] ?? '-';
    final reason = (log['error_reason'] as String?)?.trim();

    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
        titlePadding: const EdgeInsets.fromLTRB(20, 20, 20, 0),
        title: Row(
          children: [
            Icon(widget.responded ? Icons.check_circle_rounded : Icons.error_rounded, color: _color),
            const SizedBox(width: 10),
            Expanded(
              child: Text(name?.isNotEmpty == true ? name! : 'Unknown client',
                  style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 18)),
            ),
          ],
        ),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (!widget.responded) ...[
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: AppColors.error.withValues(alpha: 0.08),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text('Why it failed',
                        style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: AppColors.error)),
                    const SizedBox(height: 4),
                    Text(reason?.isNotEmpty == true ? reason! : 'The call did not complete.',
                        style: const TextStyle(fontSize: 14, color: AppColors.textPrimary)),
                  ],
                ),
              ),
              const SizedBox(height: 14),
            ],
            _detailRow('Result', widget.responded ? 'Answered, full message delivered' : _shortReason(log)),
            _detailRow('Call length', '$duration seconds'),
            _detailRow('Ended by', _endedByText(log)),
            _detailRow('Phone', '$phone'),
            _detailRow('Policy', '${log['policy_number'] ?? '-'}'),
            _detailRow('Time', Formatters.dateTime(date)),
            if (_sourceLabel(log) != null) _detailRow('Type', _sourceLabel(log)!),
            if (log['cost_credits'] != null)
              _detailRow('Cost', '${log['cost_credits']} credits'),
          ],
        ),
        actionsAlignment: MainAxisAlignment.spaceBetween,
        actions: [
          if (_hasRecording(log))
            TextButton.icon(
              onPressed: () => _playRecording(log),
              icon: const Icon(Icons.play_circle_rounded),
              label: const Text('Recording'),
            ),
          if (!widget.responded)
            TextButton.icon(
              onPressed: () => _sendWhatsApp(log),
              icon: const Icon(Icons.chat_rounded, color: Color(0xFF25D366)),
              label: const Text('WhatsApp'),
            ),
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Close')),
        ],
      ),
    );
  }

  Widget _detailRow(String label, String value) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 92,
            child: Text(label, style: const TextStyle(color: AppColors.textSecondary, fontSize: 13)),
          ),
          Expanded(
            child: Text(value, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13)),
          ),
        ],
      ),
    );
  }
}
