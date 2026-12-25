UPDATE notifications
SET message = CASE title
    WHEN 'Late arrival recorded' THEN COALESCE(CONCAT('تأخرت يوم ',
      REGEXP_SUBSTR(message, '[0-9]{4}-[0-9]{2}-[0-9]{2}'), ' بمقدار ',
      REPLACE(REGEXP_SUBSTR(message, '[0-9]+ minutes'), ' minutes', ''),
      ' دقيقة بعد انتهاء فترة السماح. يمكنك طلب تصحيح سجل الحضور.'),
      'تم تسجيل تأخرك عن الدوام. يمكنك طلب تصحيح سجل الحضور.')
    WHEN 'Attendance warning approved' THEN 'تم اعتماد تنبيه بشأن حضورك. يمكنك الرد أو تقديم اعتراض.'
    WHEN 'Task overdue' THEN CONCAT('انتهى الموعد المحدد للمهمة «', message, '».')
    WHEN 'Task deadline approaching' THEN CONCAT('اقترب الموعد المحدد للمهمة «', message, '».')
  END,
  title = CASE title
    WHEN 'Late arrival recorded' THEN 'تم تسجيل تأخرك'
    WHEN 'Attendance warning approved' THEN 'تم اعتماد تنبيه بشأن الحضور'
    WHEN 'Task overdue' THEN 'تجاوزت المهمة موعدها النهائي'
    WHEN 'Task deadline approaching' THEN 'اقترب الموعد النهائي للمهمة'
  END
WHERE (type = 'attendance_late' AND title = 'Late arrival recorded')
   OR (type = 'attendance_warning' AND title = 'Attendance warning approved')
   OR (type = 'task_overdue' AND title = 'Task overdue')
   OR (type IN ('deadline_1h','deadline_2h','deadline_3h') AND title = 'Task deadline approaching');

UPDATE notification_dispatch
SET body = CASE title
    WHEN 'Late arrival recorded' THEN COALESCE(CONCAT('تأخرت يوم ',
      REGEXP_SUBSTR(body, '[0-9]{4}-[0-9]{2}-[0-9]{2}'), ' بمقدار ',
      REPLACE(REGEXP_SUBSTR(body, '[0-9]+ minutes'), ' minutes', ''),
      ' دقيقة بعد انتهاء فترة السماح. يمكنك طلب تصحيح سجل الحضور.'),
      'تم تسجيل تأخرك عن الدوام. يمكنك طلب تصحيح سجل الحضور.')
    WHEN 'Attendance warning approved' THEN 'تم اعتماد تنبيه بشأن حضورك. يمكنك الرد أو تقديم اعتراض.'
    WHEN 'Task overdue' THEN CONCAT('انتهى الموعد المحدد للمهمة «', body, '».')
    WHEN 'Task deadline approaching' THEN CONCAT('اقترب الموعد المحدد للمهمة «', body, '».')
  END,
  title = CASE title
    WHEN 'Late arrival recorded' THEN 'تم تسجيل تأخرك'
    WHEN 'Attendance warning approved' THEN 'تم اعتماد تنبيه بشأن الحضور'
    WHEN 'Task overdue' THEN 'تجاوزت المهمة موعدها النهائي'
    WHEN 'Task deadline approaching' THEN 'اقترب الموعد النهائي للمهمة'
  END
WHERE (event_key LIKE 'lateness:%' AND title = 'Late arrival recorded')
   OR (event_key LIKE 'warning:%' AND title = 'Attendance warning approved')
   OR (event_key LIKE 'deadline:%' AND title IN ('Task overdue','Task deadline approaching'));
