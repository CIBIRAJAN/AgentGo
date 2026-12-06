import 'package:supabase_flutter/supabase_flutter.dart';

/// Reads editable values from the `app_content` key/value table.
///
/// This lets templates (like the WhatsApp reminder message) be changed in
/// Supabase without rebuilding the app. Values are cached in memory for the
/// session; call [refresh] to drop the cache after an edit.
class AppContentService {
  AppContentService._();

  static final Map<String, String?> _cache = {};

  /// Fetch a value by key. Returns null if missing or on error.
  static Future<String?> get(String key) async {
    if (_cache.containsKey(key)) return _cache[key];
    try {
      final res = await Supabase.instance.client
          .from('app_content')
          .select('value')
          .eq('Key', key)
          .maybeSingle();
      final v = res?['value'] as String?;
      _cache[key] = v;
      return v;
    } catch (_) {
      return null;
    }
  }

  /// Drop the cache so the next [get] re-reads from the server.
  static void refresh() => _cache.clear();
}
