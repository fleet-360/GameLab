import React from 'react';
/** A field's problem, as the engine or the server names it (Q28). */
export default function FieldError({ errors, field }) {
  const message = errors?.get(field);
  return message ? <small className="field-error" role="alert">{message}</small> : null;
}
