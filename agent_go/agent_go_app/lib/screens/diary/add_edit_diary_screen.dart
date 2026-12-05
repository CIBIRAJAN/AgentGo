import 'package:flutter/material.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:geolocator/geolocator.dart';
import 'package:geocoding/geocoding.dart';
import '../../config/theme/app_colors.dart';
import '../../models/agent_diary_model.dart';
import '../../services/agent_diary_service.dart';
import '../../utils/formatters.dart';

class AddEditDiaryScreen extends StatefulWidget {
  final AgentDiaryModel? diary;

  const AddEditDiaryScreen({super.key, this.diary});

  @override
  State<AddEditDiaryScreen> createState() => _AddEditDiaryScreenState();
}

class _AddEditDiaryScreenState extends State<AddEditDiaryScreen> {
  final _formKey = GlobalKey<FormState>();
  late final AgentDiaryService _service;

  final TextEditingController _nameController = TextEditingController();
  final TextEditingController _phoneController = TextEditingController();
  final TextEditingController _addressController = TextEditingController();
  final TextEditingController _noteController = TextEditingController();
  final TextEditingController _amountController = TextEditingController();

  DateTime? _date1;
  DateTime? _date2;
  DateTime? _date3;

  bool _isPaid = false;
  bool _isSaving = false;
  bool _isFetchingLocation = false;

  @override
  void initState() {
    super.initState();
    _service = AgentDiaryService(Supabase.instance.client);
    if (widget.diary != null) {
      _nameController.text = widget.diary!.name;
      _phoneController.text = widget.diary!.phoneNumber ?? '';
      _addressController.text = widget.diary!.address ?? '';
      _noteController.text = widget.diary!.note ?? '';
      _isPaid = widget.diary!.isPaid;
      if (widget.diary!.amountReceived != null) {
        final amt = widget.diary!.amountReceived!;
        _amountController.text =
            amt == amt.truncateToDouble() ? amt.toInt().toString() : amt.toString();
      }
      _date1 = widget.diary!.appointmentDate1;
      _date2 = widget.diary!.appointmentDate2;
      _date3 = widget.diary!.appointmentDate3;
    }
  }

  @override
  void dispose() {
    _nameController.dispose();
    _phoneController.dispose();
    _addressController.dispose();
    _noteController.dispose();
    _amountController.dispose();
    super.dispose();
  }

  Future<void> _pickDate(int index) async {
    final now = DateTime.now();
    final pickedDate = await showDatePicker(
      context: context,
      initialDate: now,
      firstDate: now.subtract(const Duration(days: 365)),
      lastDate: now.add(const Duration(days: 3650)),
    );

    if (pickedDate != null && mounted) {
      final pickedTime = await showTimePicker(
        context: context,
        initialTime: TimeOfDay.now(),
      );
      if (pickedTime != null) {
        final finalDateTime = DateTime(
          pickedDate.year,
          pickedDate.month,
          pickedDate.day,
          pickedTime.hour,
          pickedTime.minute,
        );
        setState(() {
          if (index == 1) _date1 = finalDateTime;
          if (index == 2) _date2 = finalDateTime;
          if (index == 3) _date3 = finalDateTime;
        });
      }
    }
  }

  Future<void> _fetchLocation() async {
    setState(() => _isFetchingLocation = true);
    try {
      bool serviceEnabled = await Geolocator.isLocationServiceEnabled();
      if (!serviceEnabled) {
        throw Exception('Location services are disabled.');
      }

      LocationPermission permission = await Geolocator.checkPermission();
      if (permission == LocationPermission.denied) {
        permission = await Geolocator.requestPermission();
        if (permission == LocationPermission.denied) {
          throw Exception('Location permissions are denied');
        }
      }

      if (permission == LocationPermission.deniedForever) {
        throw Exception('Location permissions are permanently denied, we cannot request permissions.');
      }

      Position position = await Geolocator.getCurrentPosition(
          desiredAccuracy: LocationAccuracy.best);
      
      List<Placemark> placemarks = await placemarkFromCoordinates(
          position.latitude, position.longitude);

      if (placemarks.isNotEmpty) {
        final Placemark place = placemarks.first;
        final parts = [
          place.street,
          place.subLocality,
          place.locality,
          place.administrativeArea,
          place.postalCode,
          place.country,
        ].where((e) => e != null && e.isNotEmpty).toList();
        
        setState(() {
          _addressController.text = parts.join(', ');
        });
        
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Location fetched successfully!'), backgroundColor: AppColors.success),
        );
      }
    } catch (e) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(e.toString()), backgroundColor: AppColors.error),
      );
    } finally {
      if (mounted) setState(() => _isFetchingLocation = false);
    }
  }

  double? _parseAmount() {
    if (!_isPaid) return null;
    final raw = _amountController.text.trim().replaceAll(',', '');
    if (raw.isEmpty) return null;
    return double.tryParse(raw);
  }

  Future<void> _save() async {
    if (!_formKey.currentState!.validate()) return;

    setState(() => _isSaving = true);
    try {
      if (widget.diary == null) {
        await _service.createDiary(
          name: _nameController.text.trim(),
          phoneNumber: _phoneController.text.trim().isEmpty ? null : _phoneController.text.trim(),
          address: _addressController.text.trim().isEmpty ? null : _addressController.text.trim(),
          note: _noteController.text.trim().isEmpty ? null : _noteController.text.trim(),
          isPaid: _isPaid,
          amountReceived: _parseAmount(),
          date1: _date1,
          date2: _date2,
          date3: _date3,
        );
      } else {
        await _service.updateDiary(
          id: widget.diary!.id,
          name: _nameController.text.trim(),
          phoneNumber: _phoneController.text.trim().isEmpty ? null : _phoneController.text.trim(),
          address: _addressController.text.trim().isEmpty ? null : _addressController.text.trim(),
          note: _noteController.text.trim().isEmpty ? null : _noteController.text.trim(),
          isPaid: _isPaid,
          amountReceived: _parseAmount(),
          existingPaidAt: widget.diary!.paidAt,
          date1: _date1,
          date2: _date2,
          date3: _date3,
        );
      }
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Error: $e'), backgroundColor: AppColors.error),
        );
      }
    } finally {
      if (mounted) setState(() => _isSaving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.diary == null ? 'Add Appointment' : 'Edit Appointment'),
        actions: [
          TextButton(
            onPressed: _isSaving ? null : _save,
            child: _isSaving
                ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                : const Text('Save', style: TextStyle(color: AppColors.secondary, fontWeight: FontWeight.bold, fontSize: 16)),
          ),
          const SizedBox(width: 8),
        ],
      ),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(20),
        child: Form(
          key: _formKey,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              TextFormField(
                controller: _nameController,
                decoration: const InputDecoration(
                  labelText: 'Client Name *',
                  prefixIcon: Icon(Icons.person_outline_rounded),
                ),
                validator: (val) => (val == null || val.isEmpty) ? 'Name is required' : null,
              ),
              const SizedBox(height: 16),
              TextFormField(
                controller: _phoneController,
                decoration: const InputDecoration(
                  labelText: 'Phone Number',
                  prefixIcon: Icon(Icons.phone_outlined),
                ),
                keyboardType: TextInputType.phone,
              ),
              const SizedBox(height: 16),
              Row(
                crossAxisAlignment: CrossAxisAlignment.center,
                children: [
                  Expanded(
                    child: TextFormField(
                      controller: _addressController,
                      decoration: const InputDecoration(
                        labelText: 'Address',
                        prefixIcon: Icon(Icons.location_on_outlined),
                      ),
                      maxLines: 2,
                      minLines: 1,
                    ),
                  ),
                  const SizedBox(width: 12),
                  IconButton(
                    onPressed: _isFetchingLocation ? null : _fetchLocation,
                    icon: _isFetchingLocation
                        ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))
                        : const Icon(Icons.my_location_rounded, color: AppColors.secondary),
                    tooltip: 'Fetch Live Location',
                    style: IconButton.styleFrom(
                      backgroundColor: AppColors.secondary.withValues(alpha: 0.1),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 16),
              TextFormField(
                controller: _noteController,
                decoration: const InputDecoration(
                  labelText: 'Note',
                  hintText: 'e.g. Paid ₹5000 cash on 12th — remember to record',
                  prefixIcon: Icon(Icons.sticky_note_2_outlined),
                  alignLabelWithHint: true,
                ),
                maxLines: 4,
                minLines: 2,
              ),
              const SizedBox(height: 24),
              // Money received tracker — the core of "remember who gave money".
              Container(
                decoration: BoxDecoration(
                  color: _isPaid
                      ? AppColors.success.withValues(alpha: 0.08)
                      : AppColors.surface,
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(
                    color: _isPaid
                        ? AppColors.success.withValues(alpha: 0.4)
                        : AppColors.border,
                  ),
                ),
                child: Column(
                  children: [
                    SwitchListTile(
                      value: _isPaid,
                      onChanged: (val) => setState(() => _isPaid = val),
                      activeColor: AppColors.success,
                      contentPadding: const EdgeInsets.symmetric(horizontal: 12),
                      title: const Text('Money Received',
                          style: TextStyle(fontWeight: FontWeight.bold)),
                      subtitle: Text(
                        _isPaid
                            ? 'Marked as given — recorded so you won\'t forget'
                            : 'Turn on when this client gives money',
                        style: const TextStyle(fontSize: 12, color: AppColors.textTertiary),
                      ),
                      secondary: Icon(
                        _isPaid ? Icons.check_circle_rounded : Icons.payments_outlined,
                        color: _isPaid ? AppColors.success : AppColors.textTertiary,
                      ),
                    ),
                    if (_isPaid)
                      Padding(
                        padding: const EdgeInsets.fromLTRB(12, 0, 12, 12),
                        child: TextFormField(
                          controller: _amountController,
                          decoration: const InputDecoration(
                            labelText: 'Amount Received (₹)',
                            prefixIcon: Icon(Icons.currency_rupee_rounded),
                            hintText: 'e.g. 5000',
                          ),
                          keyboardType: const TextInputType.numberWithOptions(decimal: true),
                        ),
                      ),
                  ],
                ),
              ),
              const SizedBox(height: 32),
              const Text('Appointment Dates', style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
              const Text('Choose up to 3 dates to review. Notifications will be sent 1 day prior.', style: TextStyle(color: AppColors.textTertiary, fontSize: 12)),
              const SizedBox(height: 16),
              _buildDatePicker(1, _date1),
              _buildDatePicker(2, _date2),
              _buildDatePicker(3, _date3),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildDatePicker(int index, DateTime? dateVal) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: InkWell(
        onTap: () => _pickDate(index),
        borderRadius: BorderRadius.circular(12),
        child: Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(
            border: Border.all(color: AppColors.border),
            borderRadius: BorderRadius.circular(12),
            color: AppColors.surface,
          ),
          child: Row(
            children: [
              const Icon(Icons.calendar_month_rounded, color: AppColors.secondary),
              const SizedBox(width: 16),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('Appointment Date $index', style: const TextStyle(fontWeight: FontWeight.bold)),
                    const SizedBox(height: 4),
                    Text(
                      dateVal != null ? Formatters.dateTime(dateVal) : 'Not set',
                      style: TextStyle(
                        color: dateVal != null ? AppColors.textPrimary : AppColors.textTertiary,
                      ),
                    ),
                  ],
                ),
              ),
              if (dateVal != null)
                IconButton(
                  onPressed: () {
                    setState(() {
                      if (index == 1) _date1 = null;
                      if (index == 2) _date2 = null;
                      if (index == 3) _date3 = null;
                    });
                  },
                  icon: const Icon(Icons.close_rounded, color: AppColors.error, size: 20),
                  constraints: const BoxConstraints(),
                  padding: EdgeInsets.zero,
                ),
            ],
          ),
        ),
      ),
    );
  }
}
