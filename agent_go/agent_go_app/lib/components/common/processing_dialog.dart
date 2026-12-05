import 'package:flutter/material.dart';
import '../../config/theme/app_colors.dart';

/// One step of progress: a 0..1 fraction and a status message.
class ProcessingProgress {
  final double progress;
  final String message;
  const ProcessingProgress(this.progress, this.message);
}

/// Drives an animated [showProcessingDialog]. Call [update] as work proceeds,
/// then [close] when finished.
class ProcessingController {
  final ValueNotifier<ProcessingProgress> notifier =
      ValueNotifier(const ProcessingProgress(0.02, 'Starting...'));

  void update(double progress, String message) {
    notifier.value = ProcessingProgress(progress.clamp(0.0, 1.0), message);
  }

  void dispose() => notifier.dispose();
}

/// Shows a non-dismissible dialog with an animated circular percentage ring.
/// The returned future completes when the dialog is popped.
Future<void> showProcessingDialog(
  BuildContext context,
  ProcessingController controller, {
  String title = 'Processing',
}) {
  return showDialog<void>(
    context: context,
    barrierDismissible: false,
    builder: (_) => PopScope(
      canPop: false,
      child: _ProcessingDialog(controller: controller, title: title),
    ),
  );
}

/// Runs [task] while the animated progress dialog is visible, then closes the
/// dialog (on success or error) and returns the task's result. Pass the
/// [ProcessingController] into your work to report progress via `update(...)`.
Future<T> runWithProgress<T>(
  BuildContext context,
  String title,
  Future<T> Function(ProcessingController controller) task,
) async {
  final controller = ProcessingController();
  // Not awaited — the dialog stays up until we pop it below.
  showProcessingDialog(context, controller, title: title);
  try {
    final result = await task(controller);
    controller.update(1.0, 'Completed');
    await Future<void>.delayed(const Duration(milliseconds: 350));
    return result;
  } finally {
    if (context.mounted) {
      Navigator.of(context, rootNavigator: true).pop();
    }
    controller.dispose();
  }
}

class _ProcessingDialog extends StatelessWidget {
  final ProcessingController controller;
  final String title;

  const _ProcessingDialog({required this.controller, required this.title});

  @override
  Widget build(BuildContext context) {
    return Dialog(
      backgroundColor: AppColors.surface,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 28, horizontal: 24),
        child: ValueListenableBuilder<ProcessingProgress>(
          valueListenable: controller.notifier,
          builder: (context, state, _) {
            // TweenAnimationBuilder animates from the current value to the new
            // target whenever `end` changes, giving a smooth fill + count-up.
            return Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                TweenAnimationBuilder<double>(
                  tween: Tween(begin: 0, end: state.progress),
                  duration: const Duration(milliseconds: 450),
                  curve: Curves.easeOut,
                  builder: (context, value, __) => SizedBox(
                    width: 104,
                    height: 104,
                    child: Stack(
                      alignment: Alignment.center,
                      children: [
                        SizedBox(
                          width: 104,
                          height: 104,
                          child: CircularProgressIndicator(
                            value: value,
                            strokeWidth: 8,
                            backgroundColor: AppColors.border,
                            valueColor: const AlwaysStoppedAnimation<Color>(
                                AppColors.secondary),
                          ),
                        ),
                        Text(
                          '${(value * 100).round()}%',
                          style: const TextStyle(
                            fontSize: 22,
                            fontWeight: FontWeight.w800,
                            color: AppColors.textPrimary,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 22),
                Text(
                  title,
                  style: const TextStyle(
                      fontSize: 16,
                      fontWeight: FontWeight.w700,
                      color: AppColors.textPrimary),
                ),
                const SizedBox(height: 6),
                Text(
                  state.message,
                  textAlign: TextAlign.center,
                  style: const TextStyle(
                      fontSize: 13, color: AppColors.textSecondary),
                ),
              ],
            );
          },
        ),
      ),
    );
  }
}
