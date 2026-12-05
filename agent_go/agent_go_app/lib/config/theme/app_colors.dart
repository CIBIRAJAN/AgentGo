import 'package:flutter/material.dart';

/// Gorgeous Soft Mint Green (Foodizo-style) color palette for AgentGo.
class AppColors {
  AppColors._();

  // ── Primary Brand (Lush Organic Mint Green) ──
  static const Color primary = Color(0xFF2E7D32); // Premium Mint Green (Foodizo theme)
  static const Color primaryLight = Color(0xFFE8F5E9); // Soft Pastel Mint Green background/pill
  static const Color primaryDark = Color(0xFF1B5E20); // Deep Forest Green
  static const Color primarySurface = Color(0xFFF1F8F3); // Subtly tinted off-white mint background

  // ── Secondary / Dark Accent (Neomorphic contrast) ──
  static const Color secondary = Color(0xFF1E3A2F); // Extremely Dark Green-Black
  static const Color secondaryLight = Color(0xFF2D5A47);
  static const Color secondaryDark = Color(0xFF0F1E18);

  // ── Status Colors ──
  static const Color success = Color(0xFF2E7D32);
  static const Color successLight = Color(0xFFE8F5E9);
  static const Color successDark = Color(0xFF1B5E20);
  
  static const Color warning = Color(0xFFF59E0B);
  static const Color warningLight = Color(0xFFFEF3C7);
  static const Color warningDark = Color(0xFFD97706);
  
  static const Color error = Color(0xFFEF4444);
  static const Color errorLight = Color(0xFFFEE2E2);
  static const Color errorDark = Color(0xFFDC2626);

  static const Color info = Color(0xFF1E88E5);
  static const Color infoLight = Color(0xFFE3F2FD);

  // ── Neutrals ──
  static const Color background = Color(0xFFF5F7F5); // Premium off-white soft mint background
  static const Color surface = Color(0xFFFFFFFF);
  static const Color surfaceVariant = Color(0xFFEAECEB);
  static const Color border = Color(0xFFE1E5E2);
  static const Color borderLight = Color(0xFFF0F2F1);
  static const Color textPrimary = Color(0xFF0F172A); // Clean Slate-900 Primary text
  static const Color textSecondary = Color(0xFF475569); // Slate-600 Secondary text
  static const Color textTertiary = Color(0xFF94A3B8); // Slate-400 Tertiary text
  static const Color textOnPrimary = Color(0xFFFFFFFF); // White text on Green
  static const Color textOnDark = Color(0xFFFFFFFF);

  // ── Shadows ──
  static const Color shadow = Color(0x052E7D32); // Tinted soft green shadow
  static const Color shadowDark = Color(0x0C2E7D32);

  // ── Gradients ──
  static const LinearGradient primaryGradient = LinearGradient(
    colors: [primary, Color(0xFF388E3C)],
    begin: Alignment.topLeft,
    end: Alignment.bottomRight,
  );

  static const LinearGradient heroGradient = LinearGradient(
    colors: [primary, secondary],
    begin: Alignment.topLeft,
    end: Alignment.bottomRight,
  );

  static const LinearGradient darkGradient = LinearGradient(
    colors: [secondary, secondaryDark],
    begin: Alignment.topLeft,
    end: Alignment.bottomRight,
  );
}
