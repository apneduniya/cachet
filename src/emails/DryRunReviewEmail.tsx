interface DryRunReviewEmailProps {
  previews: { participantName: string; url: string }[];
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

/**
 * Participant names are CSV-sourced and rendered as JSX text children, so
 * @react-email/render's underlying React renderer escapes them the same way
 * MagicLinkEmail/CertificateDeliveredEmail are escaped -- unlike the
 * hand-built HTML string this replaces, a crafted name here can't inject
 * markup into the organizer's review email.
 */
export function DryRunReviewEmail({ previews }: DryRunReviewEmailProps) {
  return (
    <table role="presentation" width="100%" style={wrapper} cellPadding={0} cellSpacing={0}>
      <tbody>
        <tr>
          <td>
            <table role="presentation" style={card} cellPadding={0} cellSpacing={0}>
              <tbody>
                <tr>
                  <td>
                    <p style={{ fontSize: 16, color: "#111827" }}>
                      {`Here are ${previews.length} sample certificates. Review field placement before approving the real send.`}
                    </p>
                    <ul style={{ fontSize: 14, color: "#111827", paddingLeft: 20 }}>
                      {previews.map((p) => (
                        <li key={p.url}>
                          {p.participantName}: <a href={p.url}>{p.url}</a>
                        </li>
                      ))}
                    </ul>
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
