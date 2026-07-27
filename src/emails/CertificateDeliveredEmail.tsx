interface CertificateDeliveredEmailProps {
  participantName: string;
  eventName: string;
  organizationName: string;
  claimUrl: string;
  certificateDownloadUrl: string;
}

const wrapper: React.CSSProperties = {
  fontFamily: "Helvetica, Arial, sans-serif",
  backgroundColor: "#f5f5f5",
  padding: "32px 0",
};

const card: React.CSSProperties = {
  maxWidth: 480,
  margin: "0 auto",
  backgroundColor: "#ffffff",
  borderRadius: 8,
  padding: 32,
};

const button: React.CSSProperties = {
  display: "inline-block",
  backgroundColor: "#111827",
  color: "#ffffff",
  textDecoration: "none",
  padding: "12px 20px",
  borderRadius: 6,
  fontWeight: 600,
  marginTop: 16,
};

const secondaryLink: React.CSSProperties = {
  color: "#374151",
  fontSize: 14,
};

export function CertificateDeliveredEmail({
  participantName,
  eventName,
  organizationName,
  claimUrl,
  certificateDownloadUrl,
}: CertificateDeliveredEmailProps) {
  return (
    <table role="presentation" width="100%" style={wrapper} cellPadding={0} cellSpacing={0}>
      <tbody>
        <tr>
          <td>
            <table role="presentation" style={card} cellPadding={0} cellSpacing={0}>
              <tbody>
                <tr>
                  <td>
                    <p style={{ fontSize: 16, color: "#111827" }}>{`Hi ${participantName},`}</p>
                    <p style={{ fontSize: 16, color: "#111827", lineHeight: 1.5 }}>
                      {/* A single template literal, not adjacent JSX text nodes -- React/SSR can otherwise
                          drop the whitespace between an expression and the text right after it. Confirmed
                          in this exact route-handler context (not reproducible in a bare script), so this
                          fix is defensive by design rather than tied to a fully diagnosed root cause. */}
                      {`Your certificate for ${eventName} from ${organizationName} is ready.`}
                    </p>
                    <a href={claimUrl} style={button}>
                      Claim your Stamp
                    </a>
                    <p style={{ marginTop: 24 }}>
                      <a href={certificateDownloadUrl} style={secondaryLink}>
                        Or just download the certificate PDF
                      </a>
                    </p>
                    <p style={{ fontSize: 12, color: "#9ca3af", marginTop: 32 }}>
                      This certificate is valid on its own — the PDF you download contains everything needed to
                      verify it, even if this link ever stops working.
                    </p>
                  </td>
                </tr>
              </tbody>
            </table>
          </td>
        </tr>
      </tbody>
    </table>
  );
}
