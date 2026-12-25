const levels = Object.freeze({
  notice: 'تنبيه',
  'written-warning': 'إنذار خطي',
  'formal-action': 'إجراء رسمي',
});
const warningStatuses = Object.freeze({
  proposed: 'مقترح',
  approved: 'معتمد',
  rejected: 'مرفوض',
});
const dateFormat = new Intl.DateTimeFormat('ar-SY', {
  timeZone: 'Asia/Damascus', calendar: 'gregory', dateStyle: 'long',
});
const numberFormat = new Intl.NumberFormat('ar-SY');

function dateLabel(day) {
  return dateFormat.format(new Date(day + 'T12:00:00Z'));
}

function attendanceNotice(kind, record) {
  if (kind === 'absence') {
    return { title: 'تم تسجيل غيابك',
      message: 'لم يُسجَّل وقت حضور لك يوم ' + dateLabel(record.work_date) +
        ' قبل نهاية الدوام. يمكنك طلب تصحيح سجل الحضور.' };
  }
  return { title: 'تم تسجيل تأخرك',
    message: 'تأخرت يوم ' + dateLabel(record.work_date) + ' بمقدار ' +
      numberFormat.format(record.minutes) + ' دقيقة بعد انتهاء فترة السماح. يمكنك طلب تصحيح سجل الحضور.' };
}

function warningNotice(level) {
  return { title: 'تم اعتماد تنبيه بشأن الحضور',
    message: 'تم اعتماد «' + levels[level] + '» بشأن حضورك. يمكنك الرد أو تقديم اعتراض من صفحة التنبيهات.' };
}

function deadlineNotice(minutes, taskTitle) {
  return { title: minutes < 0 ? 'تجاوزت المهمة موعدها النهائي' : 'اقترب الموعد النهائي للمهمة',
    message: (minutes < 0 ? 'انتهى الموعد المحدد للمهمة «' : 'اقترب الموعد المحدد للمهمة «') + taskTitle + '».' };
}

module.exports = { levels, warningStatuses, attendanceNotice, warningNotice, deadlineNotice };
