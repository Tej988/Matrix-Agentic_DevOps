{{- define "matrix.fullname" -}}
{{ .Release.Name }}
{{- end -}}

{{- define "matrix.labels" -}}
app.kubernetes.io/name: matrix
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}
