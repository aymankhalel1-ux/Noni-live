'use strict';
/* غلاف رفيع: المصدر الواحد بقى shared/protocol.js (سطح المكتب والموبايل).
   في المتصفح بيتحمّل shared/protocol.js قبل الملف ده من index.html. */
(function (root) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = require('../shared/protocol.js');
  } else {
    root.LiveProtocol = root.SharedProtocol;
  }
})(typeof self !== 'undefined' ? self : this);
