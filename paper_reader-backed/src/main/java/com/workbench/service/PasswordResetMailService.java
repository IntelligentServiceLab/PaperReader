package com.workbench.service;

import com.workbench.common.BizException;
import com.workbench.config.AuthProperties;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.mail.MailException;
import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;

/**
 * 找回密码邮件发送服务：支持 SMTP 真实发信与本地控制台日志兜底。
 */
@Slf4j
@Service
public class PasswordResetMailService {

    private final ObjectProvider<JavaMailSender> mailSenderProvider;
    private final AuthProperties authProperties;
    private final String configuredUsername;

    @Autowired
    public PasswordResetMailService(ObjectProvider<JavaMailSender> mailSenderProvider,
                                    AuthProperties authProperties,
                                    @Value("${spring.mail.username:}") String configuredUsername) {
        this.mailSenderProvider = mailSenderProvider;
        this.authProperties = authProperties;
        this.configuredUsername = configuredUsername;
    }

    public void sendResetCode(String toEmail, String username, String code, int expiresInSeconds) {
        int expireMinutes = Math.max(1, (expiresInSeconds + 59) / 60);
        AuthProperties.MailProperties mailProps = authProperties.getMail();
        if (mailProps != null && mailProps.isEnabled()) {
            JavaMailSender mailSender = mailSenderProvider.getIfAvailable();
            if (mailSender == null) {
                log.error("auth.mail.enabled=true but JavaMailSender bean is unavailable (check spring.mail.host)");
                throw BizException.badGateway("邮件服务尚未配置完成，请联系管理员");
            }
            String fromAddress = StringUtils.hasText(mailProps.getFrom())
                    ? mailProps.getFrom().trim()
                    : (StringUtils.hasText(configuredUsername) ? configuredUsername.trim() : null);

            SimpleMailMessage message = new SimpleMailMessage();
            if (fromAddress != null) {
                message.setFrom(fromAddress);
            }
            message.setTo(toEmail);
            message.setSubject("[Paper Reader] 密码重置验证码");
            message.setText(buildBody(username, code, expireMinutes));
            try {
                mailSender.send(message);
                log.info("Sent password reset email to {}", toEmail);
                return;
            } catch (MailException ex) {
                log.error("Failed to send password reset email to {}: {}", toEmail, ex.getMessage());
                throw BizException.badGateway("重置邮件发送失败，请稍后重试");
            }
        }

        if (mailProps == null || mailProps.isDevLogFallback()) {
            log.info("[DEV-MAIL] 密码重置验证码 -> username={}, email={}, code={}, expiresInMinutes={}",
                    username, toEmail, code, expireMinutes);
            return;
        }

        throw BizException.badGateway("邮件发送服务未启用，请联系管理员");
    }

    private String buildBody(String username, String code, int expireMinutes) {
        return "您好，" + username + "：\n\n"
                + "您正在申请重置 Paper Reader 登录密码。\n"
                + "本次一次性验证码为：" + code + "\n"
                + "验证码有效期为 " + expireMinutes + " 分钟，请勿向他人泄露。\n\n"
                + "如果这不是您的操作，请忽略此邮件并检查账号安全。";
    }
}
