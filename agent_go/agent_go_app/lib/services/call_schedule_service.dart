import 'package:supabase_flutter/supabase_flutter.dart';

/// Bulk and scheduled AI reminder calls.
///
/// The app only writes a row to `call_schedules`. A server job runs every
/// 2 minutes: when the time comes it queues every pending due of that month
/// (with a phone number, not already called in the last 20 hours) and places
/// the calls 4 at a time. The phone can be closed meanwhile. Unanswered or
/// busy calls are retried automatically (up to 2 times, 2 hours apart) when
/// the agent has auto-retry switched on.
class CallScheduleService {
  final SupabaseClient _client;
  CallScheduleService(this._client);

  /// Queue calls for every pending due of [dueMonth] for each agent in
  /// [userIds]. [runAt] null = start now (bulk call).
  Future<int> schedule({
    required List<String> userIds,
    required String dueMonth,
    DateTime? runAt,
  }) async {
    final me = _client.auth.currentUser?.id;
    if (me == null) throw Exception('Not signed in');
    final when = (runAt ?? DateTime.now()).toUtc().toIso8601String();
    final rows = userIds
        .toSet()
        .map((id) => {
              'user_id': id,
              'requested_by': me,
              'due_month': dueMonth,
              'run_at': when,
            })
        .toList();
    await _client.from('call_schedules').insert(rows);
    return rows.length;
  }

  /// Upcoming and recent schedules, newest first.
  Future<List<Map<String, dynamic>>> list(List<String> userIds) async {
    final data = await _client
        .from('call_schedules')
        .select()
        .inFilter('user_id', userIds)
        .order('run_at', ascending: false)
        .limit(30);
    return List<Map<String, dynamic>>.from(data);
  }

  /// Cancel a schedule that has not started yet.
  Future<void> cancel(String id) async {
    await _client
        .from('call_schedules')
        .update({'status': 'cancelled'})
        .eq('id', id)
        .eq('status', 'pending');
  }

  /// Calls waiting in the queue (bulk, scheduled or retries).
  Future<int> queuedCount(List<String> userIds) async {
    final data = await _client
        .from('call_queue')
        .select('id')
        .inFilter('user_id', userIds)
        .eq('status', 'queued');
    return (data as List).length;
  }
}
